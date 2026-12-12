import React, {useEffect, useRef, useState} from 'react';
import {
  Disc3,
  Eye,
  EyeOff,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {useAudioPreview} from '../context/AudioPreviewContext.tsx';
import type {BingoTrack} from '../types/bingo.ts';
import {apiUrl} from '../utils/api.ts';
import {playDrawSound} from '../utils/soundFx.ts';

interface DJDeckPlayerProps {
  currentTrack: BingoTrack | null;
  isHost: boolean;
  blindMode: boolean;
  revealed: boolean;
  playerAudioEnabled: boolean;
  remotePlaying: boolean;
  drawnCount: number;
  totalPoolCount: number;
  onDrawNext: () => void;
  onToggleReveal: (revealed: boolean) => void;
  onSyncAudio: (playing: boolean) => void;
}

export const DJDeckPlayer: React.FC<DJDeckPlayerProps> = ({
  currentTrack,
  isHost,
  blindMode,
  revealed,
  playerAudioEnabled,
  remotePlaying,
  drawnCount,
  totalPoolCount,
  onDrawNext,
  onToggleReveal,
  onSyncAudio,
}) => {
  const {stopPreview} = useAudioPreview();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playAttemptIdRef = useRef(0);
  const usingProxyRef = useRef(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(30);
  const [volume, setVolume] = useState(0.85);
  const [muted, setMuted] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [audioError, setAudioError] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);
  const [localListenEnabled, setLocalListenEnabled] = useState(isHost || playerAudioEnabled);

  useEffect(() => {
    if (isHost) {
      setLocalListenEnabled(true);
    }
  }, [isHost]);

  const canPlayHere = isHost || (playerAudioEnabled && localListenEnabled);
  const showTrackDetails = !blindMode || revealed;

  const loadTrackSource = (track: BingoTrack, useProxy: boolean, shouldPlay: boolean) => {
    const audio = audioRef.current;
    if (!audio) return;

    const shouldUseProxy = useProxy || !track.preview;
    const src = shouldUseProxy
      ? apiUrl(`/api/deezer/preview/${track.id}`)
      : track.preview;
    const attemptId = ++playAttemptIdRef.current;
    usingProxyRef.current = shouldUseProxy;
    setAudioError(false);

    audio.pause();
    audio.src = src;
    audio.load();

    if (shouldPlay) {
      stopPreview();
      const playPromise = audio.play();
      if (playPromise !== undefined) {
        playPromise
          .then(() => {
            if (playAttemptIdRef.current !== attemptId) return;
            setIsPlaying(true);
            setAutoplayBlocked(false);
            setAudioError(false);
          })
          .catch((err) => {
            if (playAttemptIdRef.current !== attemptId) return;
            if (err instanceof DOMException && err.name === 'AbortError') return;
            if (err instanceof DOMException && err.name === 'NotAllowedError') {
              setIsPlaying(false);
              setAutoplayBlocked(true);
              return;
            }
            if (!usingProxyRef.current && track.id > 0) {
              loadTrackSource(track, true, true);
              return;
            }
            setIsPlaying(false);
            setAutoplayBlocked(true);
          });
      }
    } else {
      setIsPlaying(false);
    }
  };

  useEffect(() => {
    setCoverFailed(false);
    setAudioError(false);
    setCurrentTime(0);
    setDuration(30);

    if (!currentTrack) {
      playAttemptIdRef.current += 1;
      audioRef.current?.pause();
      setIsPlaying(false);
      return;
    }

    if (isHost) {
      playDrawSound();
    }

    loadTrackSource(currentTrack, false, canPlayHere && remotePlaying);
  }, [currentTrack?.id]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrack || isHost) return;
    if (!canPlayHere) {
      audio.pause();
      setIsPlaying(false);
      return;
    }
    if (remotePlaying && audio.paused) {
      if (audio.error || audio.readyState === 0) {
        loadTrackSource(currentTrack, true, true);
        return;
      }
      stopPreview();
      audio
        .play()
        .then(() => {
          setIsPlaying(true);
          setAutoplayBlocked(false);
        })
        .catch(() => setAutoplayBlocked(true));
    } else if (!remotePlaying && !audio.paused) {
      audio.pause();
      setIsPlaying(false);
    }
  }, [remotePlaying, canPlayHere, isHost, currentTrack?.id, stopPreview]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = muted ? 0 : volume;
    }
  }, [volume, muted]);

  const handleTogglePlay = () => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;

    if (!audio.paused && !audio.ended) {
      playAttemptIdRef.current += 1;
      audio.pause();
      setIsPlaying(false);
      if (isHost) onSyncAudio(false);
      return;
    }

    stopPreview();
    setAudioError(false);

    // Reload from fresh proxy if previous load errored or never initialized
    if (audio.error || audio.readyState === 0 || !audio.src) {
      loadTrackSource(currentTrack, true, true);
      if (isHost) onSyncAudio(true);
      return;
    }

    if (audio.ended) {
      try {
        audio.currentTime = 0;
      } catch {
        // Ignore
      }
    }

    const attemptId = ++playAttemptIdRef.current;
    audio
      .play()
      .then(() => {
        if (playAttemptIdRef.current !== attemptId) return;
        setIsPlaying(true);
        setAutoplayBlocked(false);
        if (isHost) onSyncAudio(true);
      })
      .catch((err) => {
        if (playAttemptIdRef.current !== attemptId) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!usingProxyRef.current && currentTrack.id > 0) {
          loadTrackSource(currentTrack, true, true);
          if (isHost) onSyncAudio(true);
          return;
        }
        setAutoplayBlocked(true);
      });
  };

  const handleReplay = () => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;
    stopPreview();
    if (audio.error || audio.readyState === 0 || !audio.src) {
      loadTrackSource(currentTrack, true, true);
      if (isHost) onSyncAudio(true);
      return;
    }
    try {
      audio.currentTime = 0;
    } catch {
      // Ignore
    }
    const attemptId = ++playAttemptIdRef.current;
    audio
      .play()
      .then(() => {
        if (playAttemptIdRef.current !== attemptId) return;
        setIsPlaying(true);
        setAutoplayBlocked(false);
        if (isHost) onSyncAudio(true);
      })
      .catch(() => {
        if (playAttemptIdRef.current !== attemptId) return;
        loadTrackSource(currentTrack, true, true);
      });
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value);
    if (audioRef.current) {
      audioRef.current.currentTime = val;
      setCurrentTime(val);
    }
  };

  const formatSeconds = (sec: number) => {
    const s = Math.max(0, Math.floor(sec));
    return `0:${s.toString().padStart(2, '0')}`;
  };

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <section
      aria-label="Platine musicale Deezer"
      className="rounded-3xl bg-gradient-to-br from-[#191233] via-[#140F2A] to-[#111B29] text-[#FAF7FF] border-2 border-[#6366F1]/30 p-4 sm:p-5 shadow-[0_8px_0_rgba(19,14,41,0.22)]"
    >
      <audio
        ref={audioRef}
        preload="auto"
        playsInline
        onPlay={() => {
          setIsPlaying(true);
          setAutoplayBlocked(false);
          setAudioError(false);
        }}
        onPause={() => setIsPlaying(false)}
        onTimeUpdate={() => {
          if (audioRef.current) {
            setCurrentTime(audioRef.current.currentTime);
            if (Number.isFinite(audioRef.current.duration) && audioRef.current.duration > 0) {
              setDuration(audioRef.current.duration);
            }
          }
        }}
        onEnded={() => {
          setIsPlaying(false);
          if (isHost) onSyncAudio(false);
        }}
        onError={() => {
          if (currentTrack && currentTrack.id > 0 && !usingProxyRef.current) {
            loadTrackSource(currentTrack, true, canPlayHere && (remotePlaying || isPlaying));
            return;
          }
          setAudioError(true);
          setIsPlaying(false);
        }}
      />

      <div className="flex flex-col sm:flex-row sm:items-center gap-3.5 sm:gap-4">
        {/* Clickable Vinyl / Album Cover */}
        <div className="flex items-center gap-3 sm:gap-4 min-w-0 flex-1">
          <button
            type="button"
            onClick={canPlayHere && currentTrack ? handleTogglePlay : undefined}
            aria-label={
              isPlaying ? 'Mettre en pause le morceau' : 'Lire le morceau'
            }
            className={`group relative h-16 w-16 sm:h-24 sm:w-24 shrink-0 rounded-2xl bg-[#241B46] border border-indigo-400/25 flex items-center justify-center overflow-hidden shadow-md ${
              canPlayHere && currentTrack ? 'cursor-pointer' : 'cursor-default'
            }`}
          >
            {currentTrack && showTrackDetails && currentTrack.cover && !coverFailed ? (
              <img
                src={currentTrack.coverBig || currentTrack.cover}
                alt={`Pochette de ${currentTrack.titleShort}`}
                referrerPolicy="no-referrer"
                onError={() => setCoverFailed(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="h-full w-full flex items-center justify-center bg-gradient-to-br from-[#2B2054] to-[#140F2A]">
                <Disc3
                  className={`w-10 h-10 text-[#34D399] ${isPlaying ? 'animate-vinyl-spin' : ''}`}
                />
              </div>
            )}
            {canPlayHere && currentTrack && (
              <span
                className={`absolute inset-0 flex items-center justify-center transition-opacity ${
                  isPlaying
                    ? 'bg-black/25 opacity-0 group-hover:opacity-100'
                    : 'bg-black/40 opacity-100'
                }`}
              >
                <span className="h-9 w-9 rounded-full bg-[#059669] text-white flex items-center justify-center shadow-lg">
                  {isPlaying ? (
                    <Pause className="w-4 h-4 fill-current" />
                  ) : (
                    <Play className="w-4 h-4 fill-current ml-0.5" />
                  )}
                </span>
              </span>
            )}
          </button>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-xs text-[#9CA3AF] font-mono tabular-nums">
              <span>
                Titre {drawnCount}/{totalPoolCount}
              </span>
              <span aria-hidden="true">·</span>
              <span>{isPlaying ? 'En lecture' : currentTrack ? 'En pause' : 'Prêt'}</span>
            </div>

            {currentTrack ? (
              showTrackDetails ? (
                <div className="mt-1">
                  <h2 className="font-display text-lg sm:text-xl font-bold text-white truncate">
                    {currentTrack.titleShort}
                  </h2>
                  <p className="text-sm text-[#B4B8C2] truncate">{currentTrack.artist}</p>
                </div>
              ) : (
                <div className="mt-1">
                  <h2 className="font-display text-lg sm:text-xl font-bold text-white">
                    Morceau mystère
                  </h2>
                  <p className="text-sm text-[#B4B8C2]">Mode Blind Test</p>
                </div>
              )
            ) : (
              <div className="mt-1">
                <h2 className="font-display text-lg sm:text-xl font-bold text-white">
                  En attente du tirage
                </h2>
                <p className="text-sm text-[#B4B8C2]">
                  {isHost
                    ? 'Tirez le premier morceau pour commencer.'
                    : 'L’hôte va lancer le premier extrait.'}
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Host Primary Actions */}
        {isHost ? (
          <div className="flex items-center gap-2 w-full sm:w-auto shrink-0">
            {blindMode && currentTrack && (
              <button
                type="button"
                onClick={() => onToggleReveal(!revealed)}
                className="min-h-[44px] flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl border border-white/15 bg-white/10 hover:bg-white/15 text-xs sm:text-sm font-medium text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {revealed ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                {revealed ? 'Masquer' : 'Révéler'}
              </button>
            )}
            <button
              type="button"
              onClick={onDrawNext}
              disabled={drawnCount >= totalPoolCount}
              className="min-h-[44px] flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-4 sm:px-5 py-2.5 rounded-xl bg-[#059669] hover:bg-[#047857] disabled:opacity-40 text-xs sm:text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer active:scale-[0.98]"
            >
              <SkipForward className="w-4 h-4 shrink-0" />
              {drawnCount === 0 ? 'Tirer le 1er titre' : 'Morceau suivant'}
            </button>
          </div>
        ) : (
          playerAudioEnabled && (
            <button
              type="button"
              onClick={() => {
                const next = !localListenEnabled;
                setLocalListenEnabled(next);
                if (next && audioRef.current && currentTrack) {
                  stopPreview();
                  audioRef.current.play().then(() => setIsPlaying(true)).catch(() => {});
                } else if (!next && audioRef.current) {
                  audioRef.current.pause();
                  setIsPlaying(false);
                }
              }}
              className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl border border-white/15 bg-white/10 hover:bg-white/15 text-sm font-medium text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {localListenEnabled ? (
                <>
                  <Volume2 className="w-4 h-4 text-[#10B981]" />
                  Audio actif ici
                </>
              ) : (
                <>
                  <VolumeX className="w-4 h-4 text-[#9CA3AF]" />
                  Écouter ici
                </>
              )}
            </button>
          )
        )}
      </div>

      {/* Audio Controls */}
      {currentTrack && canPlayHere && (
        <div className="mt-4 pt-4 border-t border-white/10 space-y-3">
          {autoplayBlocked && (
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl bg-white/10 px-3.5 py-2.5 text-xs sm:text-sm">
              <span className="text-white">
                Appuyez pour activer le son.
              </span>
              <button
                type="button"
                onClick={handleTogglePlay}
                className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-[#059669] hover:bg-[#047857] text-xs font-semibold text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                Activer le son
              </button>
            </div>
          )}

          {audioError && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-500/15 border border-amber-500/30 px-3.5 py-2 text-xs text-amber-200">
              <span>Cet extrait Deezer n’a pas pu se charger.</span>
              {isHost && (
                <button
                  type="button"
                  onClick={onDrawNext}
                  className="underline font-medium whitespace-nowrap cursor-pointer"
                >
                  Passer au suivant
                </button>
              )}
            </div>
          )}

          <div className="flex items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={handleTogglePlay}
              aria-label={isPlaying ? 'Mettre en pause' : 'Lire l’extrait'}
              className="min-h-[42px] min-w-[42px] sm:min-h-[44px] sm:min-w-[44px] rounded-xl bg-white text-[#14161B] hover:bg-gray-100 flex items-center justify-center transition-colors shrink-0 cursor-pointer"
            >
              {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 ml-0.5" />}
            </button>

            <button
              type="button"
              onClick={handleReplay}
              aria-label="Réécouter depuis le début"
              className="min-h-[42px] min-w-[42px] sm:min-h-[44px] sm:min-w-[44px] rounded-xl bg-white/10 hover:bg-white/15 text-white flex items-center justify-center transition-colors shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
            </button>

            <div className="flex-1 flex items-center gap-2 sm:gap-2.5 min-w-0">
              <span className="text-[11px] sm:text-xs font-mono tabular-nums text-[#9CA3AF] w-8 sm:w-9 text-right shrink-0">
                {formatSeconds(currentTime)}
              </span>
              <div className="relative flex-1 flex items-center h-6 min-w-[48px]">
                <div className="w-full h-1.5 rounded-full bg-white/15 overflow-hidden">
                  <div
                    className="h-full disco-ribbon transition-[width] duration-150"
                    style={{width: `${progressPct}%`}}
                  />
                </div>
                <input
                  type="range"
                  min={0}
                  max={duration || 30}
                  step={0.1}
                  value={currentTime}
                  onChange={handleSeek}
                  aria-label="Position dans l'extrait"
                  className="absolute inset-0 w-full opacity-0 cursor-pointer"
                />
              </div>
              <span className="text-[11px] sm:text-xs font-mono tabular-nums text-[#9CA3AF] w-8 sm:w-9 shrink-0">
                {formatSeconds(duration)}
              </span>
            </div>

            <div className="hidden sm:flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                aria-label={muted ? 'Réactiver le son' : 'Couper le son'}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-[#9CA3AF] hover:text-white cursor-pointer"
              >
                {muted || volume === 0 ? (
                  <VolumeX className="w-4 h-4" />
                ) : (
                  <Volume2 className="w-4 h-4" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => {
                  setMuted(false);
                  setVolume(Number(e.target.value));
                }}
                aria-label="Volume"
                className="w-20 accent-[#10B981] cursor-pointer"
              />
            </div>
          </div>
        </div>
      )}

      {!isHost && !playerAudioEnabled && (
        <p className="mt-3 pt-3 border-t border-white/10 text-xs text-[#9CA3AF]">
          Audio sur l’appareil de l’hôte.
        </p>
      )}
    </section>
  );
};
