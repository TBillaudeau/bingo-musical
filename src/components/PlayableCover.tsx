import React, {useState} from 'react';
import {Disc3, Pause, Play} from 'lucide-react';
import {
  useAudioPreview,
  useAudioPreviewProgress,
} from '../context/AudioPreviewContext.tsx';
import {useI18n} from '../context/I18nContext.tsx';
import type {BingoTrack} from '../types/bingo.ts';
import {hapticPlay} from '../utils/haptics.ts';

interface PlayableCoverProps {
  track: BingoTrack;
  sizeClass?: string;
  roundedClass?: string;
  showAlways?: boolean;
  buttonSize?: 'xs' | 'sm' | 'md';
}

const ActiveProgressBar: React.FC = () => {
  const progress = useAudioPreviewProgress();
  return (
    <span className="absolute bottom-0 left-0 right-0 h-1 bg-black/40">
      <span
        className="block h-full bg-[#10B981] transition-[width] duration-150"
        style={{width: `${Math.round(progress * 100)}%`}}
      />
    </span>
  );
};

export const PlayableCover: React.FC<PlayableCoverProps> = React.memo(
  ({
    track,
    sizeClass = 'h-12 w-12',
    roundedClass = 'rounded-xl',
    showAlways = false,
    buttonSize = 'sm',
  }) => {
    const {playingTrack, isPlaying, toggleTrack} = useAudioPreview();
    const {tr} = useI18n();
    const [imgFailed, setImgFailed] = useState(false);

    const active = playingTrack?.id === track.id && isPlaying;

    const handleClick = (e: React.MouseEvent) => {
      e.stopPropagation();
      hapticPlay();
      toggleTrack(track);
    };

    const circleSize =
      buttonSize === 'xs'
        ? 'h-5 w-5'
        : buttonSize === 'md'
          ? 'h-8 w-8'
          : 'h-6 w-6';
    const iconSize =
      buttonSize === 'xs'
        ? 'w-2.5 h-2.5'
        : buttonSize === 'md'
          ? 'w-3.5 h-3.5'
          : 'w-2.5 h-2.5';

    return (
      <button
        type="button"
        onClick={handleClick}
        aria-label={
          active
            ? tr(`Mettre en pause ${track.titleShort}`, `Pause ${track.titleShort}`)
            : tr(`Écouter un extrait de ${track.titleShort}`, `Play preview of ${track.titleShort}`)
        }
        className={`group/cover relative ${sizeClass} ${roundedClass} overflow-hidden bg-[#E5E7EB] dark:bg-[#232734] shrink-0 flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#10B981] cursor-pointer`}
      >
        {track.cover && !imgFailed ? (
          <img
            src={track.coverBig || track.cover}
            alt={tr(`Pochette de ${track.titleShort}`, `Cover art for ${track.titleShort}`)}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className={`h-full w-full object-cover transition-transform duration-200 ${
              active
                ? 'scale-105 brightness-75'
                : 'group-hover/cover:scale-105 group-hover/cover:brightness-75'
            }`}
          />
        ) : (
          <div className="h-full w-full flex items-center justify-center bg-[#161923] text-[#10B981]">
            <Disc3 className={`w-1/2 h-1/2 ${active ? 'animate-vinyl-spin' : ''}`} />
          </div>
        )}

        <span
          className={`absolute inset-0 flex items-center justify-center transition-opacity duration-150 ${
            active
              ? 'opacity-100 bg-black/30'
              : showAlways
                ? 'opacity-90 bg-black/15 group-hover/cover:bg-black/35'
                : 'opacity-0 group-hover/cover:opacity-100 focus-visible:opacity-100 bg-black/30'
          }`}
        >
          <span
            className={`${circleSize} rounded-full flex items-center justify-center shadow-sm transition-transform ${
              active
                ? 'bg-[#10B981] text-white scale-100'
                : 'bg-white/95 text-[#111318] group-hover/cover:scale-105'
            }`}
          >
            {active ? (
              <Pause className={`${iconSize} fill-current`} />
            ) : (
              <Play className={`${iconSize} fill-current ml-0.5`} />
            )}
          </span>
        </span>

        {active && <ActiveProgressBar />}
      </button>
    );
  }
);
