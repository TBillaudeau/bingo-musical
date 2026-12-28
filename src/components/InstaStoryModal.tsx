import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Check, Download, Loader2, Share2, X} from 'lucide-react';
import QRCode from 'qrcode';
import {useI18n} from '../context/I18nContext.tsx';
import {useAccessibleDialog} from '../hooks/useAccessibleDialog.ts';
import type {
  BingoCell,
  BingoTrack,
  GridSize,
  RoomStatus,
  WinnerRecord,
} from '../types/bingo.ts';
import {apiUrl} from '../utils/api.ts';

type StoryThemeId = 'disco' | 'emerald' | 'gold';

interface InstaStoryModalProps {
  mode: 'game' | 'playlist';
  playlistTitle: string;
  shareUrl?: string;
  roomCode?: string;
  roomStatus?: RoomStatus;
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
  {
    labelFr: string;
    labelEn: string;
    bgTop: string;
    bgMid: string;
    bgBot: string;
    accent: string;
    accent2: string;
  }
> = {
  disco: {
    labelFr: 'Nuit Disco',
    labelEn: 'Disco Night',
    bgTop: '#160E35',
    bgMid: '#231652',
    bgBot: '#0B1829',
    accent: '#10B981',
    accent2: '#818CF8',
  },
  emerald: {
    labelFr: 'Émeraude Live',
    labelEn: 'Emerald Live',
    bgTop: '#062621',
    bgMid: '#0A3B31',
    bgBot: '#0D1326',
    accent: '#34D399',
    accent2: '#38BDF8',
  },
  gold: {
    labelFr: 'Podium Or',
    labelEn: 'Gold Podium',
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

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
) {
  const sw = img.naturalWidth || img.width;
  const sh = img.naturalHeight || img.height;
  if (!sw || !sh) return;

  const targetRatio = w / h;
  const sourceRatio = sw / sh;
  let sx = 0;
  let sy = 0;
  let sWidth = sw;
  let sHeight = sh;

  if (sourceRatio > targetRatio) {
    sWidth = sh * targetRatio;
    sx = (sw - sWidth) / 2;
  } else {
    sHeight = sw / targetRatio;
    sy = (sh - sHeight) / 2;
  }

  ctx.save();
  drawRoundedRect(ctx, x, y, w, h, radius);
  ctx.clip();
  ctx.drawImage(img, sx, sy, sWidth, sHeight, x, y, w, h);
  ctx.restore();
}

function loadProxiedCover(rawCoverUrl: string): Promise<HTMLImageElement | null> {
  if (!rawCoverUrl) return Promise.resolve(null);
  const proxiedUrl = apiUrl(`/api/deezer/cover?url=${encodeURIComponent(rawCoverUrl)}`);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    let settled = false;
    const finish = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(result);
    };
    const timer = window.setTimeout(() => finish(null), 5000);
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = proxiedUrl;
  });
}

async function preloadCovers(urls: string[]): Promise<Map<string, HTMLImageElement>> {
  const unique = Array.from(new Set(urls.filter(Boolean)));
  const results = await Promise.all(
    unique.map(async (u) => ({url: u, img: await loadProxiedCover(u)}))
  );
  const map = new Map<string, HTMLImageElement>();
  for (const item of results) {
    if (item.img) {
      map.set(item.url, item.img);
    }
  }
  return map;
}

export const InstaStoryModal: React.FC<InstaStoryModalProps> = ({
  mode,
  playlistTitle,
  shareUrl = '',
  roomCode,
  roomStatus,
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
  const {tr, isEn} = useI18n();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [themeId, setThemeId] = useState<StoryThemeId>('disco');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [rendering, setRendering] = useState(true);
  const [sharing, setSharing] = useState(false);

  const hasWinners = winners.length > 0;
  const isFinishedOrWon = hasWinners || roomStatus === 'finished';
  const dialogRef = useAccessibleDialog<HTMLDivElement>({open: true, onClose});

  useEffect(() => {
    let cancelled = false;
    setRendering(true);

    const renderStory = async () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      // Preload all needed Deezer covers via same-origin proxy (zero canvas tainting)
      const coverUrls: string[] = [];
      if (mode === 'game' && card && card.length > 0) {
        for (const cell of card) {
          const url = cell?.track?.cover || cell?.track?.coverBig || '';
          if (url) coverUrls.push(url);
        }
      } else {
        for (const t of tracks.slice(0, 7)) {
          const url = t.cover || t.coverBig || '';
          if (url) coverUrls.push(url);
        }
      }

      const coverMap = await preloadCovers(coverUrls);
      if (cancelled) return;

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
      const rad = ctx.createRadialGradient(W * 0.5, 520, 60, W * 0.5, 520, 640);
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
        mode === 'game'
          ? isFinishedOrWon
            ? tr('BINGO MUSICAL · RÉCAP DE LA SOIRÉE', 'MUSIC BINGO · PARTY RECAP')
            : tr('BINGO MUSICAL · PARTIE EN DIRECT', 'MUSIC BINGO · LIVE GAME')
          : tr('BINGO MUSICAL · PLAYLIST PARTAGÉE', 'MUSIC BINGO · SHARED PLAYLIST');
      ctx.fillText(subline, W / 2, 190);

      // Hero Headline Card
      drawRoundedRect(ctx, 84, 248, W - 168, 286, 44);
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 2;
      ctx.stroke();

      const topWinner = winners[0];

      if (mode === 'game') {
        ctx.fillStyle = theme.accent;
        ctx.font = '700 76px "Fraunces Variable", Georgia, serif';
        ctx.fillText(
          hasWinners ? tr('BINGO !', 'BINGO!') : tr('SOIRÉE EN COURS', 'PARTY IN PROGRESS'),
          W / 2,
          355
        );

        ctx.fillStyle = '#FFFFFF';
        ctx.font = '700 44px "Plus Jakarta Sans Variable", sans-serif';
        const subtitle =
          hasWinners && topWinner
            ? tr(
                `🏆 ${topWinner.playerName} remporte la manche`,
                `🏆 ${topWinner.playerName} wins the round`
              )
            : `${playerEmoji} ${playerName || tr('En piste !', 'On the floor!')}`;
        ctx.fillText(fitText(ctx, subtitle, W - 240), W / 2, 430);

        ctx.fillStyle = 'rgba(250,247,255,0.78)';
        ctx.font = '500 32px "Plus Jakarta Sans Variable", sans-serif';
        ctx.fillText(fitText(ctx, playlistTitle, W - 240), W / 2, 492);
      } else {
        ctx.fillStyle = theme.accent;
        ctx.font = '700 42px "JetBrains Mono Variable", monospace';
        ctx.fillText(
          tr(`${tracks.length} TITRES DEEZER`, `${tracks.length} DEEZER TRACKS`),
          W / 2,
          336
        );

        ctx.fillStyle = '#FFFFFF';
        ctx.font = '700 62px "Fraunces Variable", Georgia, serif';
        ctx.fillText(fitText(ctx, playlistTitle, W - 230), W / 2, 424);

        ctx.fillStyle = 'rgba(250,247,255,0.75)';
        ctx.font = '500 30px "Plus Jakarta Sans Variable", sans-serif';
        ctx.fillText(
          tr(
            'Prête pour ta prochaine soirée Bingo Musical',
            'Ready for your next Music Bingo night'
          ),
          W / 2,
          490
        );
      }

      // Center Visual Block
      if (mode === 'game' && card && card.length > 0) {
        const boxX = 84;
        const boxY = 582;
        const boxW = W - 168;
        const boxH = 916;
        drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 48);
        ctx.fillStyle = 'rgba(11,8,24,0.72)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.14)';
        ctx.lineWidth = 2;
        ctx.stroke();

        const pad = 34;
        const gap = gridSize === 5 ? 12 : 16;
        const innerSize = boxW - pad * 2;
        const cellSize = (innerSize - gap * (gridSize - 1)) / gridSize;
        const cellRadius = gridSize === 5 ? 18 : 24;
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

          // Tile base
          drawRoundedRect(ctx, cx, cy, cellSize, cellSize, cellRadius);
          ctx.fillStyle = cell?.isFree ? theme.accent : '#1A1432';
          ctx.fill();

          if (cell?.isFree) {
            ctx.fillStyle = '#0B0818';
            ctx.font = '700 44px "Fraunces Variable", serif';
            ctx.textAlign = 'center';
            ctx.fillText('★', cx + cellSize / 2, cy + cellSize / 2 + 8);
            ctx.font = '700 18px "JetBrains Mono Variable", monospace';
            ctx.fillText(tr('JOKER', 'FREE'), cx + cellSize / 2, cy + cellSize / 2 + 38);
          } else if (cell?.track) {
            const coverUrl = cell.track.cover || cell.track.coverBig || '';
            const coverImg = coverUrl ? coverMap.get(coverUrl) : undefined;

            if (coverImg) {
              drawCoverImage(ctx, coverImg, cx, cy, cellSize, cellSize, cellRadius);
            } else {
              // Clean vinyl fallback tile if cover unavailable
              ctx.save();
              drawRoundedRect(ctx, cx, cy, cellSize, cellSize, cellRadius);
              ctx.clip();
              const fbGrad = ctx.createLinearGradient(cx, cy, cx + cellSize, cy + cellSize);
              fbGrad.addColorStop(0, '#261D4A');
              fbGrad.addColorStop(1, '#120E24');
              ctx.fillStyle = fbGrad;
              ctx.fillRect(cx, cy, cellSize, cellSize);
              ctx.restore();
            }

            // Readability overlay: dim unmarked tiles so marked/winning covers pop
            ctx.save();
            drawRoundedRect(ctx, cx, cy, cellSize, cellSize, cellRadius);
            ctx.clip();

            if (!isMarked) {
              ctx.fillStyle = 'rgba(11,8,24,0.48)';
              ctx.fillRect(cx, cy, cellSize, cellSize);
            } else if (isWin) {
              ctx.fillStyle = `${theme.accent}2E`;
              ctx.fillRect(cx, cy, cellSize, cellSize);
            } else {
              ctx.fillStyle = `${theme.accent2}24`;
              ctx.fillRect(cx, cy, cellSize, cellSize);
            }

            // Bottom gradient scrim for legible title/artist
            const scrim = ctx.createLinearGradient(cx, cy + cellSize * 0.35, cx, cy + cellSize);
            scrim.addColorStop(0, 'rgba(8,6,18,0)');
            scrim.addColorStop(0.55, 'rgba(8,6,18,0.62)');
            scrim.addColorStop(1, 'rgba(8,6,18,0.92)');
            ctx.fillStyle = scrim;
            ctx.fillRect(cx, cy, cellSize, cellSize);
            ctx.restore();

            // Tile Border Highlight
            if (isWin || isMarked) {
              drawRoundedRect(ctx, cx + 2.5, cy + 2.5, cellSize - 5, cellSize - 5, cellRadius - 2);
              ctx.strokeStyle = isWin ? theme.accent : theme.accent2;
              ctx.lineWidth = isWin ? 7 : 5;
              ctx.stroke();

              // Top-right crisp check / star badge
              const badgeR = gridSize === 5 ? 16 : 20;
              const bx = cx + cellSize - badgeR - 10;
              const by = cy + badgeR + 10;
              ctx.beginPath();
              ctx.arc(bx, by, badgeR, 0, Math.PI * 2);
              ctx.fillStyle = isWin ? theme.accent : theme.accent2;
              ctx.fill();

              ctx.fillStyle = isWin ? '#0B0818' : '#FFFFFF';
              ctx.textAlign = 'center';
              ctx.font = `700 ${gridSize === 5 ? 20 : 24}px "Plus Jakarta Sans Variable", sans-serif`;
              ctx.fillText(isWin ? '★' : '✓', bx, by + (gridSize === 5 ? 7 : 8));
            } else {
              drawRoundedRect(ctx, cx + 1, cy + 1, cellSize - 2, cellSize - 2, cellRadius - 1);
              ctx.strokeStyle = 'rgba(255,255,255,0.16)';
              ctx.lineWidth = 2;
              ctx.stroke();
            }

            // Song title & artist pinned cleanly to bottom of tile
            ctx.textAlign = 'left';
            const textPadX = gridSize === 5 ? 10 : 14;
            const titleSize = gridSize === 5 ? 18 : gridSize === 4 ? 22 : 27;
            const artistSize = gridSize === 5 ? 14 : gridSize === 4 ? 17 : 20;

            ctx.fillStyle = '#FFFFFF';
            ctx.font = `700 ${titleSize}px "Plus Jakarta Sans Variable", sans-serif`;
            const titleY =
              gridSize === 5 ? cy + cellSize - 14 : cy + cellSize - (artistSize + 18);
            ctx.fillText(
              fitText(ctx, cell.track.titleShort, cellSize - textPadX * 2),
              cx + textPadX,
              titleY
            );

            if (gridSize !== 5) {
              ctx.fillStyle = 'rgba(250,247,255,0.82)';
              ctx.font = `500 ${artistSize}px "Plus Jakarta Sans Variable", sans-serif`;
              ctx.fillText(
                fitText(ctx, cell.track.artist, cellSize - textPadX * 2),
                cx + textPadX,
                cy + cellSize - 14
              );
            }
            ctx.textAlign = 'center';
          }
        }

        // Stats strip inside bottom of grid card
        const statsY = boxY + boxH - 32;
        ctx.textAlign = 'center';
        ctx.fillStyle = 'rgba(250,247,255,0.82)';
        ctx.font = '600 26px "JetBrains Mono Variable", monospace';
        const statsLine = [
          tr(
            `${markedIndices.length}/${gridSize * gridSize} cases`,
            `${markedIndices.length}/${gridSize * gridSize} tiles`
          ),
          drawnCount !== undefined
            ? tr(`${drawnCount} titres joués`, `${drawnCount} tracks played`)
            : null,
          playerCount !== undefined
            ? isEn
              ? `${playerCount} player${playerCount > 1 ? 's' : ''}`
              : `${playerCount} joueur${playerCount > 1 ? 's' : ''}`
            : null,
        ]
          .filter(Boolean)
          .join(' · ');
        ctx.fillText(statsLine, W / 2, statsY);
      } else {
        // Playlist Top Tracks Showcase WITH real album covers
        const boxX = 84;
        const boxY = 582;
        const boxW = W - 168;
        const boxH = 868;
        drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 48);
        ctx.fillStyle = 'rgba(11,8,24,0.72)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.14)';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.textAlign = 'left';
        const list = tracks.slice(0, 7);
        list.forEach((t, idx) => {
          const rowTop = boxY + 42 + idx * 114;
          const coverX = boxX + 44;
          const coverY = rowTop;
          const coverSize = 86;

          const coverUrl = t.cover || t.coverBig || '';
          const coverImg = coverUrl ? coverMap.get(coverUrl) : undefined;
          if (coverImg) {
            drawCoverImage(ctx, coverImg, coverX, coverY, coverSize, coverSize, 18);
          } else {
            drawRoundedRect(ctx, coverX, coverY, coverSize, coverSize, 18);
            ctx.fillStyle = 'rgba(255,255,255,0.1)';
            ctx.fill();
            ctx.fillStyle = theme.accent;
            ctx.textAlign = 'center';
            ctx.font = '700 32px "JetBrains Mono Variable", monospace';
            ctx.fillText(`${idx + 1}`, coverX + coverSize / 2, coverY + 54);
            ctx.textAlign = 'left';
          }

          drawRoundedRect(ctx, coverX, coverY, coverSize, coverSize, 18);
          ctx.strokeStyle = 'rgba(255,255,255,0.18)';
          ctx.lineWidth = 2;
          ctx.stroke();

          const textX = coverX + coverSize + 28;
          const maxTextW = boxW - (textX - boxX) - 44;

          ctx.fillStyle = '#FFFFFF';
          ctx.font = '700 34px "Plus Jakarta Sans Variable", sans-serif';
          ctx.fillText(fitText(ctx, t.titleShort, maxTextW), textX, rowTop + 38);

          ctx.fillStyle = 'rgba(250,247,255,0.72)';
          ctx.font = '500 26px "Plus Jakarta Sans Variable", sans-serif';
          ctx.fillText(fitText(ctx, t.artist, maxTextW), textX, rowTop + 74);
        });
        ctx.textAlign = 'center';
      }

      // Bottom Footer Card
      const hostLabel =
        typeof window !== 'undefined' ? window.location.host : 'chronobingo.app';

      if (mode === 'game') {
        // NO dead room QR code on a game/victory Story! Show a clean Podium / Résumé & Brand card
        const footY = 1546;
        const footH = 278;
        drawRoundedRect(ctx, 84, footY, W - 168, footH, 44);
        ctx.fillStyle = 'rgba(255,255,255,0.09)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.16)';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Decorative vinyl record emblem on the left
        const discCx = 214;
        const discCy = footY + footH / 2;
        ctx.save();
        ctx.beginPath();
        ctx.arc(discCx, discCy, 86, 0, Math.PI * 2);
        ctx.fillStyle = '#120E24';
        ctx.fill();
        ctx.lineWidth = 4;
        ctx.strokeStyle = 'rgba(255,255,255,0.22)';
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(discCx, discCy, 62, 0, Math.PI * 2);
        ctx.lineWidth = 2;
        ctx.strokeStyle = 'rgba(255,255,255,0.12)';
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(discCx, discCy, 36, 0, Math.PI * 2);
        ctx.fillStyle = theme.accent;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(discCx, discCy, 10, 0, Math.PI * 2);
        ctx.fillStyle = '#120E24';
        ctx.fill();
        ctx.restore();

        ctx.textAlign = 'left';
        const infoX = 336;
        const infoMaxW = W - 84 - infoX - 36;

        if (hasWinners) {
          ctx.fillStyle = theme.accent;
          ctx.font = '700 26px "JetBrains Mono Variable", monospace';
          ctx.fillText(tr('PODIUM DE LA SOIRÉE', 'NIGHT PODIUM'), infoX, footY + 86);

          const medals = ['🥇', '🥈', '🥉'];
          const podiumText = winners
            .slice(0, 3)
            .map((w, idx) => `${medals[idx] || `#${w.rank}`} ${w.playerName}`)
            .join('  ·  ');
          ctx.fillStyle = '#FFFFFF';
          ctx.font = '700 38px "Plus Jakarta Sans Variable", sans-serif';
          ctx.fillText(fitText(ctx, podiumText, infoMaxW), infoX, footY + 146);

          ctx.fillStyle = 'rgba(250,247,255,0.72)';
          ctx.font = '500 26px "Plus Jakarta Sans Variable", sans-serif';
          ctx.fillText(
            fitText(
              ctx,
              tr(`Joue gratuitement sur ${hostLabel}`, `Play free at ${hostLabel}`),
              infoMaxW
            ),
            infoX,
            footY + 206
          );
        } else {
          ctx.fillStyle = theme.accent;
          ctx.font = '700 26px "JetBrains Mono Variable", monospace';
          ctx.fillText(tr('BINGO MUSICAL ENTRE AMIS', 'MUSIC BINGO WITH FRIENDS'), infoX, footY + 86);

          ctx.fillStyle = '#FFFFFF';
          ctx.font = '700 40px "Fraunces Variable", Georgia, serif';
          ctx.fillText(
            fitText(ctx, `${playerEmoji} ${playerName || 'ChronoBingo'}`, infoMaxW),
            infoX,
            footY + 148
          );

          ctx.fillStyle = 'rgba(250,247,255,0.72)';
          ctx.font = '500 26px "Plus Jakarta Sans Variable", sans-serif';
          ctx.fillText(fitText(ctx, hostLabel, infoMaxW), infoX, footY + 206);
        }
        ctx.textAlign = 'center';
      } else {
        // Playlist mode: permanent shareable QR code so friends can import & play this playlist
        const footY = 1498;
        drawRoundedRect(ctx, 84, footY, W - 168, 322, 44);
        ctx.fillStyle = 'rgba(255,255,255,0.09)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.16)';
        ctx.lineWidth = 2;
        ctx.stroke();

        if (shareUrl) {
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
            drawRoundedRect(ctx, 134, footY + 41, 240, 240, 28);
            ctx.fillStyle = '#FFFFFF';
            ctx.fill();
            ctx.drawImage(img, 146, footY + 53, 216, 216);
          } catch {
            // Skip QR if unavailable
          }
        }

        ctx.textAlign = 'left';
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '700 42px "Fraunces Variable", Georgia, serif';
        ctx.fillText(tr('Joue cette playlist !', 'Play this playlist!'), 420, footY + 124);

        ctx.fillStyle = theme.accent;
        ctx.font = '700 34px "JetBrains Mono Variable", monospace';
        ctx.fillText(tr('Scanne le QR Code', 'Scan the QR Code'), 420, footY + 186);

        ctx.fillStyle = 'rgba(250,247,255,0.68)';
        ctx.font = '500 26px "Plus Jakarta Sans Variable", sans-serif';
        ctx.fillText(fitText(ctx, hostLabel, 530), 420, footY + 242);
      }

      if (!cancelled) {
        setRendering(false);
      }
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
    roomStatus,
    gridSize,
    card,
    markedIndices,
    winningLineIndices,
    winners,
    hasWinners,
    isFinishedOrWon,
    playerName,
    playerEmoji,
    playerCount,
    drawnCount,
    tracks,
    tr,
    isEn,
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
    a.download = `chronobingo-story-${mode === 'game' ? 'bingo' : 'playlist'}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setStatusMessage(
      tr(
        'Image 9:16 enregistrée ! Ouvre Instagram pour la publier en Story.',
        '9:16 image saved! Open Instagram to post it to your Story.'
      )
    );
  };

  const handleNativeShare = async () => {
    setSharing(true);
    setStatusMessage(null);
    try {
      const blob = await exportPngBlob();
      if (!blob) return;
      const file = new File(
        [blob],
        `chronobingo-story-${mode === 'game' ? 'bingo' : 'playlist'}.png`,
        {type: 'image/png'}
      );
      const nav = navigator as Navigator & {
        canShare?: (data: {files?: File[]}) => boolean;
      };
      if (nav.share && nav.canShare?.({files: [file]})) {
        await nav.share({
          title: `ChronoBingo · ${playlistTitle}`,
          text:
            mode === 'game'
              ? hasWinners
                ? tr(
                    `BINGO sur ChronoBingo ! 🏆 — ${playlistTitle}`,
                    `BINGO on ChronoBingo! 🏆 — ${playlistTitle}`
                  )
                : tr(
                    `Ma grille ChronoBingo — ${playlistTitle}`,
                    `My ChronoBingo card — ${playlistTitle}`
                  )
              : tr(
                  `Joue à ma playlist ChronoBingo : ${playlistTitle}`,
                  `Play my ChronoBingo playlist: ${playlistTitle}`
                ),
          files: [file],
        });
        setStatusMessage(tr('Partagé !', 'Shared!'));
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
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="insta-story-title"
      className="fixed inset-0 z-[115] flex items-center justify-center bg-[#0B0818]/80 backdrop-blur-sm p-3 sm:p-5 overflow-y-auto outline-none"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md my-auto disco-card rounded-3xl p-4 sm:p-5 space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2
              id="insta-story-title"
              className="font-display text-lg sm:text-xl font-bold text-[#1A1330] dark:text-[#FAF7FF]"
            >
              {tr('Story Instagram (9:16)', 'Instagram Story (9:16)')}
            </h2>
            <p className="text-xs text-[#574D73] dark:text-[#B8B0D4]">
              {tr('Format HD 1080×1920 prêt à poster', 'HD 1080×1920 format ready to post')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr('Fermer', 'Close')}
            className="min-h-[42px] min-w-[42px] rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] flex items-center justify-center text-[#111318] dark:text-[#F5F4F0] cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Theme Selector */}
        <div className="grid grid-cols-3 gap-1.5">
          {(Object.keys(THEMES) as StoryThemeId[]).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={themeId === key}
              onClick={() => setThemeId(key)}
              className={`min-h-[40px] rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                themeId === key
                  ? 'bg-[#047857] border-[#047857] text-white'
                  : 'bg-[#F4F5F7] dark:bg-[#101218] border-transparent text-[#574D73] dark:text-[#B8B0D4]'
              }`}
            >
              {isEn ? THEMES[key].labelEn : THEMES[key].labelFr}
            </button>
          ))}
        </div>

        {/* Live Canvas Preview */}
        <div className="relative flex justify-center">
          <canvas
            ref={canvasRef}
            className="aspect-[9/16] max-h-[52vh] w-auto rounded-2xl shadow-xl border border-black/15 dark:border-white/15 bg-[#160E35]"
          />
          {rendering && (
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="rounded-2xl bg-[#0B0818]/80 text-white px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-2 border border-white/15">
                <Loader2 className="w-4 h-4 animate-spin text-[#10B981]" />
                {tr('Chargement des pochettes…', 'Loading album covers…')}
              </div>
            </div>
          )}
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
            disabled={sharing || rendering}
            onClick={handleNativeShare}
            className="min-h-[42px] rounded-xl bg-gradient-to-r from-[#6366F1] to-[#10B981] hover:opacity-95 disabled:opacity-50 text-white text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <Share2 className="w-4 h-4" />
            {tr('Partager Story', 'Share Story')}
          </button>
          <button
            type="button"
            disabled={rendering}
            onClick={handleDownload}
            className="min-h-[42px] rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] disabled:opacity-50 text-[#111318] dark:text-[#F5F4F0] text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            {tr('Télécharger PNG', 'Download PNG')}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
