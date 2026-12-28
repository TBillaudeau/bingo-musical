import React, {useEffect, useState} from 'react';
import {Check, Copy, Share2} from 'lucide-react';
import {useI18n} from '../context/I18nContext.tsx';

interface RoomShareCardProps {
  roomCode: string;
  playlistTitle: string;
  compact?: boolean;
}

export const RoomShareCard: React.FC<RoomShareCardProps> = ({
  roomCode,
  playlistTitle,
  compact = false,
}) => {
  const {tr} = useI18n();
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);

  const joinUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/?room=${encodeURIComponent(roomCode)}`
      : `/?room=${roomCode}`;

  useEffect(() => {
    if (compact) return;
    let active = true;
    import('qrcode')
      .then((mod) =>
        mod.default.toDataURL(joinUrl, {
          width: 220,
          margin: 2,
          color: {
            dark: '#111318',
            light: '#FFFFFF',
          },
        })
      )
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [joinUrl, compact]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(joinUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    } catch {
      // Ignore clipboard errors
    }
  };

  const handleNativeShare = async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: tr(`ChronoBingo · Salon ${roomCode}`, `ChronoBingo · Room ${roomCode}`),
          text: tr(
            `Rejoins mon bingo musical "${playlistTitle}" sur ChronoBingo avec le code ${roomCode} !`,
            `Join my music bingo "${playlistTitle}" on ChronoBingo with code ${roomCode}!`
          ),
          url: joinUrl,
        });
      } catch {
        // User cancelled
      }
    } else {
      handleCopy();
    }
  };

  return (
    <div className="disco-card rounded-3xl overflow-hidden">
      <div className="h-1.5 w-full disco-ribbon" aria-hidden="true" />
      <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-5">
        {!compact && qrDataUrl && (
          <div className="shrink-0 mx-auto sm:mx-0 p-2 rounded-2xl border-2 border-dashed border-[#6366F1]/30 bg-white w-fit">
            <img
              src={qrDataUrl}
              alt={tr(
                `QR code pour rejoindre le salon ${roomCode}`,
                `QR code to join room ${roomCode}`
              )}
              className="w-28 h-28 sm:w-36 sm:h-36 block rounded-lg"
            />
          </div>
        )}

        <div className={`flex-1 min-w-0 space-y-3 text-center sm:text-left ${!compact ? 'sm:pl-2' : ''}`}>
          <div>
            <p className="text-xs font-semibold text-[#6366F1] dark:text-indigo-300">
              {tr('Code du salon', 'Room code')}
            </p>
            <p className="mt-1 font-mono text-3xl sm:text-4xl font-bold tracking-[0.22em] text-[#1A1330] dark:text-[#FAF7FF] tabular-nums">
              {roomCode}
            </p>
            <p className="mt-1 text-xs text-[#574D73] dark:text-[#B8B0D4]">
              {tr(
                'Partagez ce code ou le QR code — vos amis peuvent rejoindre même en cours de partie.',
                'Share this code or QR code — friends can join even mid-game.'
              )}
            </p>
          </div>

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center justify-center sm:justify-start gap-2 pt-1">
            <button
              type="button"
              onClick={handleCopy}
              className="min-h-[40px] sm:min-h-[42px] inline-flex items-center justify-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-1.5 sm:py-2 rounded-xl bg-[#F2ECFA] dark:bg-[#241D45] hover:bg-[#E6DCF8] dark:hover:bg-[#2F2659] border border-[#6366F1]/20 dark:border-white/10 text-xs font-semibold text-[#1A1330] dark:text-[#FAF7FF] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                  {tr('Lien copié', 'Link copied')}
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" aria-hidden="true" />
                  {tr('Copier lien', 'Copy link')}
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleNativeShare}
              className="min-h-[40px] sm:min-h-[42px] inline-flex items-center justify-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-1.5 sm:py-2 rounded-xl bg-[#047857] hover:bg-[#065F46] text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" aria-hidden="true" />
              {tr('Inviter', 'Invite')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
