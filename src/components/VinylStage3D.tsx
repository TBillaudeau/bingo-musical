import React, {useEffect, useState} from 'react';
import {Disc3, Pause, Play} from 'lucide-react';
import {useI18n} from '../context/I18nContext.tsx';

interface VinylStage3DProps {
  isPlaying: boolean;
  isDark: boolean;
  nowPlayingTitle?: string;
  nowPlayingArtist?: string;
  onTogglePlay?: () => void;
}

const MIRRORBALL_FACETS: ReadonlyArray<{x: number; y: number; o: number}> = [
  {x: 16, y: 12, o: 0.72},
  {x: 24, y: 12, o: 0.95},
  {x: 32, y: 12, o: 0.65},
  {x: 10, y: 20, o: 0.55},
  {x: 18, y: 20, o: 0.9},
  {x: 26, y: 20, o: 0.48},
  {x: 34, y: 20, o: 0.88},
  {x: 42, y: 20, o: 0.52},
  {x: 8, y: 28, o: 0.8},
  {x: 16, y: 28, o: 0.45},
  {x: 24, y: 28, o: 0.98},
  {x: 32, y: 28, o: 0.6},
  {x: 40, y: 28, o: 0.85},
  {x: 12, y: 36, o: 0.62},
  {x: 20, y: 36, o: 0.92},
  {x: 28, y: 36, o: 0.54},
  {x: 36, y: 36, o: 0.78},
  {x: 18, y: 44, o: 0.74},
  {x: 26, y: 44, o: 0.9},
  {x: 34, y: 44, o: 0.56},
];

export const VinylStage3D: React.FC<VinylStage3DProps> = ({
  isPlaying,
  isDark,
  nowPlayingTitle,
  nowPlayingArtist,
  onTogglePlay,
}) => {
  const {tr} = useI18n();
  const canToggle = Boolean(onTogglePlay);
  const [pageVisible, setPageVisible] = useState(
    () => typeof document === 'undefined' || !document.hidden
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVis = () => setPageVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  const animateActive = isPlaying && pageVisible;

  return (
    <div
      className={`relative w-full h-[240px] sm:h-[300px] lg:h-[310px] rounded-3xl overflow-hidden border-2 select-none shadow-[0_8px_0_rgba(19,14,41,0.14)] dark:shadow-[0_8px_0_rgba(5,3,14,0.65)] transition-colors ${
        isDark
          ? 'border-[#818CF8]/30 bg-gradient-to-br from-[#1C143D] via-[#120D26] to-[#0D1E28]'
          : 'border-[#6366F1]/25 bg-gradient-to-br from-[#ECE4FA] via-[#E5DBF7] to-[#D8F3EA]'
      }`}
    >
      {/* Ambient retro-disco spotlights (cheap radial gradients, zero GPU blur filter) */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute -top-12 -left-10 w-60 h-60 rounded-full transition-opacity duration-500 ${
          isPlaying ? 'opacity-90' : 'opacity-50'
        } ${
          isDark
            ? 'bg-[radial-gradient(circle,rgba(16,185,129,0.28)_0%,transparent_70%)]'
            : 'bg-[radial-gradient(circle,rgba(16,185,129,0.22)_0%,transparent_70%)]'
        }`}
      />
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute -bottom-14 -right-8 w-64 h-64 rounded-full transition-opacity duration-500 ${
          isPlaying ? 'opacity-95' : 'opacity-55'
        } ${
          isDark
            ? 'bg-[radial-gradient(circle,rgba(99,102,241,0.32)_0%,transparent_70%)]'
            : 'bg-[radial-gradient(circle,rgba(99,102,241,0.24)_0%,transparent_70%)]'
        }`}
      />

      {/* Hanging disco mirrorball (top-right corner) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-0 right-5 sm:right-7 flex flex-col items-center"
      >
        <div
          className={`w-[2px] h-5 sm:h-7 ${
            isDark ? 'bg-white/30' : 'bg-[#3B2F63]/30'
          }`}
        />
        <svg
          viewBox="0 0 56 56"
          className={`w-11 h-11 sm:w-14 sm:h-14 drop-shadow-[0_6px_14px_rgba(99,102,241,0.4)] ${
            animateActive ? 'animate-star-twinkle' : ''
          }`}
        >
          <defs>
            <radialGradient id="cb-ball-bg" cx="35%" cy="30%" r="70%">
              <stop offset="0%" stopColor="#FFFFFF" />
              <stop offset="42%" stopColor="#C7D2FE" />
              <stop offset="100%" stopColor="#4338CA" />
            </radialGradient>
            <clipPath id="cb-ball-clip">
              <circle cx="28" cy="28" r="24" />
            </clipPath>
          </defs>
          <circle cx="28" cy="28" r="24" fill="url(#cb-ball-bg)" />
          <g clipPath="url(#cb-ball-clip)">
            {MIRRORBALL_FACETS.map((f, idx) => (
              <rect
                key={idx}
                x={f.x}
                y={f.y}
                width="6.5"
                height="6.5"
                rx="1"
                fill={idx % 3 === 0 ? '#A7F3D0' : idx % 2 === 0 ? '#FFFFFF' : '#E0E7FF'}
                opacity={f.o}
              />
            ))}
          </g>
          <circle
            cx="28"
            cy="28"
            r="24"
            fill="none"
            stroke="rgba(255,255,255,0.55)"
            strokeWidth="1.2"
          />
        </svg>
      </div>

      {/* Main interactive retro turntable deck */}
      <button
        type="button"
        onClick={onTogglePlay}
        disabled={!canToggle}
        aria-label={
          isPlaying
            ? tr('Mettre en pause l’extrait musical', 'Pause music preview')
            : tr('Lancer un extrait musical Deezer', 'Play a Deezer music preview')
        }
        aria-pressed={isPlaying}
        className={`group relative w-full h-full flex items-center justify-center pb-9 sm:pb-10 px-4 focus-visible:outline-none ${
          canToggle ? 'cursor-pointer' : 'cursor-default'
        }`}
      >
        <svg
          viewBox="0 0 360 218"
          role="img"
          aria-hidden="true"
          className="w-full max-w-[330px] sm:max-w-[375px] h-auto drop-shadow-[0_14px_24px_rgba(17,14,31,0.34)] transition-transform duration-300 group-hover:scale-[1.015] group-active:scale-[0.99]"
        >
          <defs>
            <linearGradient id="cb-plinth" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor={isDark ? '#2B2152' : '#31265C'} />
              <stop offset="55%" stopColor={isDark ? '#1D163A' : '#241B47'} />
              <stop offset="100%" stopColor={isDark ? '#140F2B' : '#1A1335'} />
            </linearGradient>
            <linearGradient id="cb-sheen" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#34D399" stopOpacity="0.24" />
              <stop offset="35%" stopColor="#FFFFFF" stopOpacity="0.02" />
              <stop offset="68%" stopColor="#818CF8" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.04" />
            </linearGradient>
            <linearGradient id="cb-label" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#10B981" />
              <stop offset="55%" stopColor="#34D399" />
              <stop offset="100%" stopColor="#6366F1" />
            </linearGradient>
            <linearGradient id="cb-metal" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#E5E7EB" />
              <stop offset="50%" stopColor="#FFFFFF" />
              <stop offset="100%" stopColor="#9CA3AF" />
            </linearGradient>
          </defs>

          {/* Turntable plinth base */}
          <rect
            x="18"
            y="18"
            width="324"
            height="184"
            rx="24"
            fill="url(#cb-plinth)"
            stroke="rgba(255,255,255,0.16)"
            strokeWidth="2"
          />
          {/* Subtle inner deck bevel */}
          <rect
            x="27"
            y="27"
            width="306"
            height="166"
            rx="18"
            fill="none"
            stroke="rgba(167,139,250,0.2)"
            strokeWidth="1"
          />

          {/* Metallic platter rim */}
          <circle
            cx="134"
            cy="110"
            r="80"
            fill="#0D0A1B"
            stroke="rgba(255,255,255,0.22)"
            strokeWidth="3.5"
          />
          <circle
            cx="134"
            cy="110"
            r="76"
            fill="none"
            stroke="rgba(52,211,153,0.32)"
            strokeDasharray="3 5"
            strokeWidth="2"
          />

          {/* Spinning vinyl record */}
          <g
            className="animate-vinyl-spin"
            style={{
              transformOrigin: '134px 110px',
              animationDuration: '7s',
              animationPlayState: animateActive ? 'running' : 'paused',
            }}
          >
            <circle cx="134" cy="110" r="72" fill="#100D1E" />
            <circle cx="134" cy="110" r="72" fill="url(#cb-sheen)" />
            <circle cx="134" cy="110" r="64" fill="none" stroke="rgba(255,255,255,0.09)" strokeWidth="1" />
            <circle cx="134" cy="110" r="56" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
            <circle cx="134" cy="110" r="48" fill="none" stroke="rgba(255,255,255,0.11)" strokeWidth="1.1" />
            <circle cx="134" cy="110" r="40" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
            <circle cx="134" cy="110" r="33" fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />

            {/* Iridescent center record label */}
            <circle cx="134" cy="110" r="27" fill="url(#cb-label)" />
            <circle
              cx="134"
              cy="110"
              r="23"
              fill="none"
              stroke="rgba(255,255,255,0.45)"
              strokeWidth="0.9"
            />
            {/* Label rotation marker notch */}
            <path
              d="M124 91 A21 21 0 0 1 144 91"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="2"
              strokeLinecap="round"
              opacity="0.85"
            />
            <circle cx="134" cy="110" r="4.5" fill="#130E29" stroke="#E5E7EB" strokeWidth="1.4" />
          </g>

          {/* Center play/pause badge */}
          <g className="transition-transform duration-200">
            <circle
              cx="134"
              cy="110"
              r="16"
              fill="rgba(19,14,41,0.74)"
              stroke="rgba(255,255,255,0.42)"
              strokeWidth="1.4"
            />
            {isPlaying ? (
              <g fill="#FFFFFF">
                <rect x="128.5" y="103.5" width="3.8" height="13" rx="1.2" />
                <rect x="135.7" y="103.5" width="3.8" height="13" rx="1.2" />
              </g>
            ) : (
              <polygon points="130.5,103 141.5,110 130.5,117" fill="#FFFFFF" />
            )}
          </g>

          {/* Power & BPM indicator LEDs (bottom-left deck corner) */}
          <circle
            cx="44"
            cy="174"
            r="4.5"
            fill={isPlaying ? '#34D399' : '#6366F1'}
          />
          <circle
            cx="44"
            cy="174"
            r="8"
            fill={isPlaying ? '#34D399' : '#6366F1'}
            opacity="0.25"
          />
          <rect x="57" y="170" width="18" height="8" rx="4" fill="rgba(255,255,255,0.14)" />

          {/* Pitch fader track (right side of deck) */}
          <rect x="296" y="114" width="16" height="62" rx="8" fill="#0F0B22" stroke="rgba(255,255,255,0.12)" />
          <line x1="304" y1="122" x2="304" y2="168" stroke="rgba(255,255,255,0.22)" strokeWidth="2" strokeLinecap="round" />
          <rect
            x="298"
            y={isPlaying ? 132 : 146}
            width="12"
            height="14"
            rx="3"
            fill="url(#cb-metal)"
            className="transition-all duration-500"
          />

          {/* Tonearm gimbal base */}
          <circle cx="278" cy="58" r="20" fill="#120D28" stroke="rgba(255,255,255,0.22)" strokeWidth="2" />
          <circle cx="278" cy="58" r="11" fill="url(#cb-metal)" />

          {/* Articulated S-shaped tonearm (pivots onto vinyl when playing) */}
          <g
            style={{
              transformOrigin: '278px 58px',
              transform: isPlaying ? 'rotate(24deg)' : 'rotate(-4deg)',
              transition: 'transform 620ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          >
            {/* Counterweight */}
            <rect x="272" y="34" width="12" height="14" rx="3" fill="#9CA3AF" />
            {/* Metallic arm shaft */}
            <path
              d="M278 58 L272 118 Q269 138 253 151"
              fill="none"
              stroke="url(#cb-metal)"
              strokeWidth="4.5"
              strokeLinecap="round"
            />
            {/* Headshell & glowing emerald stylus */}
            <g transform="translate(248, 152) rotate(32)">
              <rect x="-6" y="-4" width="14" height="20" rx="3" fill="#1F2937" stroke="#E5E7EB" strokeWidth="1" />
              <circle cx="1" cy="12" r="2.6" fill={isPlaying ? '#34D399' : '#818CF8'} />
            </g>
          </g>
        </svg>
      </button>

      {/* Bottom Now-Playing Pill */}
      <div className="pointer-events-none absolute inset-x-3.5 bottom-3 flex items-center justify-between gap-2">
        <div
          className={`flex items-center gap-2 min-w-0 px-3 py-1.5 rounded-full border text-xs shadow-sm ${
            isDark
              ? 'bg-[#130E29]/92 border-white/15 text-[#FAF7FF]'
              : 'bg-[#FFFDFA]/95 border-[#6366F1]/20 text-[#1A1330]'
          }`}
        >
          {isPlaying ? (
            <Pause className="w-3.5 h-3.5 text-[#10B981] shrink-0 fill-current" aria-hidden="true" />
          ) : canToggle ? (
            <Play className="w-3.5 h-3.5 text-[#6366F1] dark:text-[#A5B4FC] shrink-0 fill-current" aria-hidden="true" />
          ) : (
            <Disc3 className="w-3.5 h-3.5 text-[#6366F1] shrink-0" aria-hidden="true" />
          )}
          <span className="font-semibold truncate">
            {nowPlayingTitle
              ? `${nowPlayingTitle}${nowPlayingArtist ? ` — ${nowPlayingArtist}` : ''}`
              : tr('Touchez la platine pour un extrait', 'Tap the turntable for a preview')}
          </span>
        </div>

        {animateActive && (
          <div
            aria-hidden="true"
            className={`flex items-end gap-0.5 h-5 px-2.5 py-1 rounded-full border shrink-0 ${
              isDark
                ? 'bg-[#130E29]/92 border-emerald-400/30'
                : 'bg-[#FFFDFA]/95 border-emerald-500/30'
            }`}
          >
            <span className="w-1 h-2.5 rounded-full bg-[#10B981] animate-eq-bar" />
            <span
              className="w-1 h-3.5 rounded-full bg-[#6366F1] animate-eq-bar"
              style={{animationDelay: '160ms'}}
            />
            <span
              className="w-1 h-2 rounded-full bg-[#34D399] animate-eq-bar"
              style={{animationDelay: '320ms'}}
            />
          </div>
        )}
      </div>
    </div>
  );
};
