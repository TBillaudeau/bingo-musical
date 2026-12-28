import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  Disc3,
  Eye,
  EyeOff,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {useAudioPreview} from '../context/AudioPreviewContext.tsx';
import {useI18n} from '../context/I18nContext.tsx';
import {useWakeLock} from '../hooks/useWakeLock.ts';
import type {AutoDjPauseSec, BingoTrack, ClipDurationSec} from '../types/bingo.ts';
import {apiUrl, getFreshPreviewUrl, isDeezerPreviewExpiringSoon} from '../utils/api.ts';
import {playDrawSound} from '../utils/soundFx.ts';

export interface DJPlaybackSnapshot {
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  countdownSec: number | null;
}

interface DJDeckPlayerProps {
  currentTrack: BingoTrack | null;
  isHost: boolean;
  isFinished?: boolean;
  blindMode: boolean;
  revealed: boolean;
  playerAudioEnabled: boolean;
  remotePlaying: boolean;
  audioTimestamp?: number;
  audioPositionSec?: number;
  clockOffsetMs?: number;
  drawnCount: number;
  totalPoolCount: number;
  clipDurationSec?: ClipDurationSec;
  autoRevealLastSec?: boolean;
  autoDjDefault?: boolean;
  autoDjPauseSec?: AutoDjPauseSec;
  nextTrackPreviewId?: number | null;
  nextTrackPreviewUrl?: string | null;
  nextTrackCover?: string | null;
  onDrawNext: () => void;
  onToggleReveal: (revealed: boolean) => void;
  onSyncAudio: (playing: boolean, positionSec?: number) => void;
  onPlaybackStateChange?: (snapshot: DJPlaybackSnapshot) => void;
}

const CLIP_DURATIONS: ClipDurationSec[] = [10, 15, 20, 30];
const AUTO_DJ_PAUSES: AutoDjPauseSec[] = [3, 5, 8];

export const DJDeckPlayer: React.FC<DJDeckPlayerProps> = ({
  currentTrack,
  isHost,
  isFinished = false,
  blindMode,
  revealed,
  playerAudioEnabled,
  remotePlaying,
  audioTimestamp = 0,
  audioPositionSec = 0,
  clockOffsetMs = 0,
  drawnCount,
  totalPoolCount,
  clipDurationSec = 30,
  autoRevealLastSec = true,
  autoDjDefault = true,
  autoDjPauseSec = 5,
  nextTrackPreviewId = null,
  nextTrackPreviewUrl = null,
  nextTrackCover = null,
  onDrawNext,
  onToggleReveal,
  onSyncAudio,
  onPlaybackStateChange,
}) => {
  const {stopPreview} = useAudioPreview();
  const {tr} = useI18n();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const preloadAudioRef = useRef<HTMLAudioElement | null>(null);
  const playAttemptIdRef = useRef(0);
  const usingProxyRef = useRef(false);
  const loadedAtRef = useRef<number>(Date.now());
  const pendingSeekSecRef = useRef<number | null>(null);
  const autoNextIntervalRef = useRef<number | null>(null);
  const fadeRafRef = useRef<number | null>(null);
  const clipEndedForTrackRef = useRef(false);
  const autoRevealedTrackRef = useRef(false);
  const onDrawNextRef = useRef(onDrawNext);
  onDrawNextRef.current = onDrawNext;
  const onToggleRevealRef = useRef(onToggleReveal);
  onToggleRevealRef.current = onToggleReveal;

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(30);
  const [activeClipDuration, setActiveClipDuration] = useState<ClipDurationSec>(clipDurationSec);
  const [volume, setVolume] = useState(0.85);
  const [muted, setMuted] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [audioError, setAudioError] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);
  const [autoNext, setAutoNext] = useState(autoDjDefault);
  const [pauseSec, setPauseSec] = useState<AutoDjPauseSec>(autoDjPauseSec);
  const [countdownSec, setCountdownSec] = useState<number | null>(null);
  const [localListenEnabled, setLocalListenEnabled] = useState(isHost || playerAudioEnabled);

  const targetVolumeRef = useRef(0.85);
  targetVolumeRef.current = muted ? 0 : volume;

  // Keep mobile screen awake while DJ music or auto-next countdown is active
  useWakeLock((isHost || localListenEnabled) && (isPlaying || countdownSec !== null));

  const cancelFade = useCallback(() => {
    if (fadeRafRef.current !== null) {
      window.cancelAnimationFrame(fadeRafRef.current);
      fadeRafRef.current = null;
    }
  }, []);

  const runFadeIn = useCallback(
    (durationMs = 380) => {
      const audio = audioRef.current;
      if (!audio) return;
      cancelFade();
      const target = targetVolumeRef.current;
      if (target <= 0) {
        audio.volume = 0;
        return;
      }
      const startTime = performance.now();
      try {
        audio.volume = 0.02;
      } catch {
        return;
      }
      const step = (now: number) => {
        const el = audioRef.current;
        if (!el || el.paused) {
          fadeRafRef.current = null;
          return;
        }
        const progress = Math.min(1, (now - startTime) / durationMs);
        // Smooth ease-out curve
        const eased = 1 - Math.pow(1 - progress, 2);
        try {
          el.volume = Math.min(1, Math.max(0, targetVolumeRef.current * eased));
        } catch {
          fadeRafRef.current = null;
          return;
        }
        if (progress < 1) {
          fadeRafRef.current = window.requestAnimationFrame(step);
        } else {
          fadeRafRef.current = null;
        }
      };
      fadeRafRef.current = window.requestAnimationFrame(step);
    },
    [cancelFade]
  );

  useEffect(() => {
    setActiveClipDuration(clipDurationSec);
  }, [clipDurationSec]);

  useEffect(() => {
    setAutoNext(autoDjDefault);
  }, [autoDjDefault]);

  useEffect(() => {
    setPauseSec(autoDjPauseSec);
  }, [autoDjPauseSec]);

  useEffect(() => () => cancelFade(), [cancelFade]);

  const cancelAutoNext = useCallback(() => {
    if (autoNextIntervalRef.current !== null) {
      window.clearInterval(autoNextIntervalRef.current);
      autoNextIntervalRef.current = null;
    }
    setCountdownSec(null);
  }, []);

  const scheduleAutoNext = useCallback(
    (seconds = 5) => {
      cancelAutoNext();
      let remaining = Math.max(1, Math.round(seconds));
      setCountdownSec(remaining);
      autoNextIntervalRef.current = window.setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          if (autoNextIntervalRef.current !== null) {
            window.clearInterval(autoNextIntervalRef.current);
            autoNextIntervalRef.current = null;
          }
          setCountdownSec(null);
          onDrawNextRef.current();
        } else {
          setCountdownSec(remaining);
        }
      }, 1000);
    },
    [cancelAutoNext]
  );

  useEffect(() => {
    if (isHost) {
      setLocalListenEnabled(true);
    }
  }, [isHost]);

  // Cancel Auto-DJ countdown if disabled, game finished, or paused by a Bingo claim
  useEffect(() => {
    if (!autoNext || isFinished || !remotePlaying) {
      cancelAutoNext();
    }
  }, [autoNext, isFinished, remotePlaying, cancelAutoNext]);

  useEffect(() => () => cancelAutoNext(), [cancelAutoNext]);

  const canPlayHere = isHost || (playerAudioEnabled && localListenEnabled);
  const canAutoAdvance = isHost && autoNext && !isFinished && drawnCount < totalPoolCount;
  const showTrackDetails = !blindMode || revealed;
  const effectiveDuration = Math.min(duration || 30, activeClipDuration);
  const advancingNext = countdownSec !== null;

  useEffect(() => {
    onPlaybackStateChange?.({
      isPlaying,
      currentTime,
      duration: effectiveDuration,
      countdownSec,
    });
  }, [isPlaying, currentTime, effectiveDuration, countdownSec, onPlaybackStateChange]);

  // Silently preload the N+1 track audio & cover for zero-latency transitions (direct Deezer CDN first to save Worker quota)
  useEffect(() => {
    const preloadEl = preloadAudioRef.current;
    if (preloadEl && canPlayHere && nextTrackPreviewId && nextTrackPreviewId > 0) {
      const nextUrl = getFreshPreviewUrl(
        nextTrackPreviewId,
        nextTrackPreviewUrl ?? undefined,
        loadedAtRef.current
      );
      if (preloadEl.getAttribute('data-preload-id') !== String(nextTrackPreviewId)) {
        preloadEl.setAttribute('data-preload-id', String(nextTrackPreviewId));
        preloadEl.src = nextUrl;
        preloadEl.load();
      }
    }
  }, [nextTrackPreviewId, nextTrackPreviewUrl, canPlayHere]);

  useEffect(() => {
    if (!nextTrackCover) return;
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.src = nextTrackCover;
  }, [nextTrackCover]);

  const computeSyncedTargetSec = useCallback(() => {
    const base = Number.isFinite(audioPositionSec) ? Math.max(0, audioPositionSec) : 0;
    if (!remotePlaying || !audioTimestamp) return base;
    const estimatedServerNow = Date.now() - clockOffsetMs;
    const elapsed = Math.max(0, (estimatedServerNow - audioTimestamp) / 1000);
    return base + elapsed;
  }, [audioPositionSec, remotePlaying, audioTimestamp, clockOffsetMs]);

  const loadTrackSource = (
    track: BingoTrack,
    useProxy: boolean,
    shouldPlay: boolean,
    startOffsetSec = 0
  ) => {
    const audio = audioRef.current;
    if (!audio) return;

    const expiringSoon = isDeezerPreviewExpiringSoon(track.preview, loadedAtRef.current);
    const shouldUseProxy = useProxy || !track.preview || expiringSoon;
    const src = shouldUseProxy
      ? apiUrl(`/api/deezer/preview/${track.id}`)
      : track.preview;
    const attemptId = ++playAttemptIdRef.current;
    usingProxyRef.current = shouldUseProxy;
    pendingSeekSecRef.current = startOffsetSec > 0.35 ? startOffsetSec : null;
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
            if (pendingSeekSecRef.current !== null && audio.readyState >= 1) {
              const target = Math.min(
                pendingSeekSecRef.current,
                Math.max(0, (audio.duration || 30) - 0.5)
              );
              pendingSeekSecRef.current = null;
              try {
                audio.currentTime = target;
                setCurrentTime(target);
              } catch {
                // Will retry on loadedmetadata
              }
            }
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
              loadTrackSource(track, true, true, startOffsetSec);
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
    cancelAutoNext();
    clipEndedForTrackRef.current = false;
    autoRevealedTrackRef.current = false;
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
      loadTrackSource(currentTrack, false, canPlayHere && remotePlaying, 0);
      return;
    }

    const syncedTarget = computeSyncedTargetSec();
    const shouldPlaySynced =
      canPlayHere && remotePlaying && syncedTarget < activeClipDuration - 0.5;
    loadTrackSource(
      currentTrack,
      false,
      shouldPlaySynced,
      shouldPlaySynced ? syncedTarget : 0
    );
  }, [currentTrack?.id]);

  // Multi-device audio sync for non-host players (play/pause + exact second drift correction)
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrack || isHost) return;
    if (!canPlayHere) {
      audio.pause();
      setIsPlaying(false);
      return;
    }

    const targetSec = computeSyncedTargetSec();

    if (remotePlaying) {
      if (targetSec >= activeClipDuration - 0.5) {
        if (!audio.paused) audio.pause();
        setIsPlaying(false);
        return;
      }
      if (audio.error || audio.readyState === 0) {
        loadTrackSource(currentTrack, true, true, targetSec);
        return;
      }
      if (audio.readyState >= 1 && Math.abs(audio.currentTime - targetSec) > 1.35) {
        try {
          audio.currentTime = Math.min(targetSec, Math.max(0, (audio.duration || 30) - 0.5));
          setCurrentTime(audio.currentTime);
        } catch {
          pendingSeekSecRef.current = targetSec;
        }
      }
      if (audio.paused) {
        stopPreview();
        audio
          .play()
          .then(() => {
            setIsPlaying(true);
            setAutoplayBlocked(false);
          })
          .catch(() => setAutoplayBlocked(true));
      }
    } else {
      if (!audio.paused) {
        audio.pause();
        setIsPlaying(false);
      }
      if (
        audio.readyState >= 1 &&
        Number.isFinite(audioPositionSec) &&
        Math.abs(audio.currentTime - audioPositionSec) > 1.2
      ) {
        try {
          audio.currentTime = Math.min(audioPositionSec, Math.max(0, (audio.duration || 30) - 0.5));
          setCurrentTime(audio.currentTime);
        } catch {
          // Ignore seek errors
        }
      }
    }
  }, [
    remotePlaying,
    audioTimestamp,
    audioPositionSec,
    canPlayHere,
    isHost,
    currentTrack?.id,
    activeClipDuration,
    computeSyncedTargetSec,
    stopPreview,
  ]);

  // Pause host local audio when room pauses remotely (e.g. a player validates Bingo!)
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !isHost || remotePlaying) return;
    if (!audio.paused) {
      audio.pause();
      setIsPlaying(false);
    }
  }, [remotePlaying, isHost]);

  useEffect(() => {
    cancelFade();
    if (audioRef.current) {
      audioRef.current.volume = muted ? 0 : volume;
    }
  }, [volume, muted, cancelFade]);

  const handleTogglePlay = () => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;
    cancelAutoNext();

    if (!audio.paused && !audio.ended) {
      playAttemptIdRef.current += 1;
      const pausedAt = audio.currentTime || 0;
      audio.pause();
      setIsPlaying(false);
      if (isHost) onSyncAudio(false, pausedAt);
      return;
    }

    stopPreview();
    setAudioError(false);

    // Reload from fresh proxy if previous load errored, never initialized, or direct URL expired
    if (
      audio.error ||
      audio.readyState === 0 ||
      !audio.src ||
      (!usingProxyRef.current && isDeezerPreviewExpiringSoon(currentTrack.preview, loadedAtRef.current))
    ) {
      const startAt = !isHost ? computeSyncedTargetSec() : audio.currentTime || 0;
      loadTrackSource(currentTrack, true, true, startAt);
      if (isHost) onSyncAudio(true, startAt);
      return;
    }

    if (audio.ended) {
      try {
        audio.currentTime = 0;
      } catch {
        // Ignore
      }
    }

    const playAt = !isHost && remotePlaying ? computeSyncedTargetSec() : audio.currentTime || 0;
    if (!isHost && remotePlaying && Math.abs(audio.currentTime - playAt) > 1.2) {
      try {
        audio.currentTime = Math.min(playAt, Math.max(0, (audio.duration || 30) - 0.5));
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
        if (isHost) onSyncAudio(true, audio.currentTime || 0);
      })
      .catch((err) => {
        if (playAttemptIdRef.current !== attemptId) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!usingProxyRef.current && currentTrack.id > 0) {
          loadTrackSource(currentTrack, true, true, playAt);
          if (isHost) onSyncAudio(true, playAt);
          return;
        }
        setAutoplayBlocked(true);
      });
  };

  const handleReplay = () => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;
    cancelAutoNext();
    stopPreview();
    if (
      audio.error ||
      audio.readyState === 0 ||
      !audio.src ||
      (!usingProxyRef.current && isDeezerPreviewExpiringSoon(currentTrack.preview, loadedAtRef.current))
    ) {
      loadTrackSource(currentTrack, true, true, 0);
      if (isHost) onSyncAudio(true, 0);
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
        if (isHost) onSyncAudio(true, 0);
      })
      .catch(() => {
        if (playAttemptIdRef.current !== attemptId) return;
        loadTrackSource(currentTrack, true, true, 0);
      });
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value);
    cancelAutoNext();
    if (audioRef.current) {
      audioRef.current.currentTime = val;
      setCurrentTime(val);
      if (isHost) {
        onSyncAudio(!audioRef.current.paused, val);
      }
    }
  };

  const formatSeconds = (sec: number) => {
    const s = Math.max(0, Math.floor(sec));
    return `0:${s.toString().padStart(2, '0')}`;
  };

  const handleTogglePlayRef = useRef(handleTogglePlay);
  handleTogglePlayRef.current = handleTogglePlay;
  const handleReplayRef = useRef(handleReplay);
  handleReplayRef.current = handleReplay;

  // Lock screen & Bluetooth speaker controls (MediaSession API, spoiler-free in Blind Test)
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    if (!currentTrack || !canPlayHere) {
      try {
        ms.playbackState = 'none';
      } catch {
        // Ignore
      }
      return;
    }

    try {
      if (typeof MediaMetadata !== 'undefined') {
        const title = showTrackDetails
          ? currentTrack.titleShort
          : tr(`Morceau mystère #${Math.max(1, drawnCount)}`, `Mystery track #${Math.max(1, drawnCount)}`);
        const artist = showTrackDetails ? currentTrack.artist : 'ChronoBingo · Blind Test';
        const artworkSrc = showTrackDetails
          ? currentTrack.coverBig || currentTrack.cover || '/pwa-512x512.png'
          : '/pwa-512x512.png';
        ms.metadata = new MediaMetadata({
          title,
          artist,
          album: 'ChronoBingo',
          artwork: [{src: artworkSrc, sizes: '512x512', type: 'image/png'}],
        });
      }
      ms.playbackState = isPlaying ? 'playing' : 'paused';
      ms.setActionHandler('play', () => {
        if (audioRef.current?.paused) handleTogglePlayRef.current();
      });
      ms.setActionHandler('pause', () => {
        if (audioRef.current && !audioRef.current.paused) handleTogglePlayRef.current();
      });
      ms.setActionHandler('previoustrack', () => {
        handleReplayRef.current();
      });
      ms.setActionHandler(
        'nexttrack',
        isHost && !isFinished && drawnCount < totalPoolCount
          ? () => {
              cancelAutoNext();
              onDrawNextRef.current();
            }
          : null
      );
    } catch {
      // Ignore partial MediaSession implementations
    }

    return () => {
      try {
        ms.setActionHandler('play', null);
        ms.setActionHandler('pause', null);
        ms.setActionHandler('previoustrack', null);
        ms.setActionHandler('nexttrack', null);
      } catch {
        // Ignore
      }
    };
  }, [
    currentTrack,
    canPlayHere,
    showTrackDetails,
    drawnCount,
    isPlaying,
    isHost,
    isFinished,
    totalPoolCount,
    cancelAutoNext,
    tr,
  ]);

  const progressPct =
    effectiveDuration > 0 ? Math.min(100, (currentTime / effectiveDuration) * 100) : 0;

  return (
    <section
      aria-label={tr('Platine musicale Deezer', 'Deezer music deck')}
      className="rounded-3xl bg-gradient-to-br from-[#191233] via-[#140F2A] to-[#111B29] text-[#FAF7FF] border-2 border-[#6366F1]/30 p-4 sm:p-5 shadow-[0_8px_0_rgba(19,14,41,0.22)]"
    >
      <audio ref={preloadAudioRef} preload="auto" muted playsInline className="hidden" aria-hidden="true" />
      <audio
        ref={audioRef}
        preload="auto"
        playsInline
        onLoadedMetadata={() => {
          const audio = audioRef.current;
          if (!audio) return;
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            setDuration(audio.duration);
          }
          if (pendingSeekSecRef.current !== null) {
            const target = Math.min(
              pendingSeekSecRef.current,
              Math.max(0, (audio.duration || 30) - 0.5)
            );
            pendingSeekSecRef.current = null;
            try {
              audio.currentTime = target;
              setCurrentTime(target);
            } catch {
              // Ignore seek error
            }
          }
        }}
        onPlay={() => {
          setIsPlaying(true);
          setAutoplayBlocked(false);
          setAudioError(false);
          runFadeIn(380);
        }}
        onPause={() => {
          cancelFade();
          setIsPlaying(false);
        }}
        onTimeUpdate={() => {
          const audio = audioRef.current;
          if (!audio) return;
          const cur = audio.currentTime;
          setCurrentTime(cur);
          const rawDur =
            Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 30;
          setDuration(rawDur);
          const capDur = Math.min(rawDur, activeClipDuration);
          const remaining = capDur - cur;

          // Smooth fade-out during the final 0.65 seconds of a clip
          if (remaining > 0 && remaining <= 0.65 && targetVolumeRef.current > 0 && fadeRafRef.current === null) {
            const factor = Math.max(0.04, remaining / 0.65);
            try {
              audio.volume = Math.min(1, Math.max(0, targetVolumeRef.current * factor));
            } catch {
              // Ignore
            }
          }

          // Automatic title reveal in Blind Test during final 5 seconds
          if (
            isHost &&
            blindMode &&
            autoRevealLastSec &&
            !revealed &&
            !autoRevealedTrackRef.current &&
            capDur >= 10 &&
            remaining <= 5
          ) {
            autoRevealedTrackRef.current = true;
            onToggleRevealRef.current(true);
          }

          // Enforce chosen clip duration (10s / 15s / 20s / 30s)
          if (
            activeClipDuration < 30 &&
            cur >= capDur - 0.15 &&
            !clipEndedForTrackRef.current
          ) {
            clipEndedForTrackRef.current = true;
            audio.pause();
            setIsPlaying(false);
            if (canAutoAdvance) {
              scheduleAutoNext(pauseSec);
            } else if (isHost) {
              onSyncAudio(false, cur);
            }
          }
        }}
        onEnded={() => {
          if (clipEndedForTrackRef.current) return;
          clipEndedForTrackRef.current = true;
          setIsPlaying(false);
          if (canAutoAdvance) {
            scheduleAutoNext(pauseSec);
          } else if (isHost) {
            onSyncAudio(false, effectiveDuration);
          }
        }}
        onError={() => {
          if (currentTrack && currentTrack.id > 0 && !usingProxyRef.current) {
            const retryOffset = !isHost && remotePlaying ? computeSyncedTargetSec() : 0;
            loadTrackSource(
              currentTrack,
              true,
              canPlayHere && (remotePlaying || isPlaying),
              retryOffset
            );
            return;
          }
          setAudioError(true);
          setIsPlaying(false);
          if (canAutoAdvance) {
            scheduleAutoNext(2);
          }
        }}
      />

      <div className="flex flex-col sm:flex-row sm:items-center gap-3.5 sm:gap-4">
        {/* Clickable Vinyl / Album Cover */}
        <div className="flex items-center gap-3 sm:gap-4 min-w-0 flex-1">
          <button
            type="button"
            onClick={canPlayHere && currentTrack ? handleTogglePlay : undefined}
            aria-label={
              isPlaying
                ? tr('Mettre en pause le morceau', 'Pause track')
                : tr('Lire le morceau', 'Play track')
            }
            className={`group relative h-16 w-16 sm:h-24 sm:w-24 shrink-0 rounded-2xl bg-[#241B46] border border-indigo-400/25 flex items-center justify-center overflow-hidden shadow-md ${
              canPlayHere && currentTrack ? 'cursor-pointer' : 'cursor-default'
            }`}
          >
            {currentTrack && showTrackDetails && currentTrack.cover && !coverFailed ? (
              <img
                src={currentTrack.coverBig || currentTrack.cover}
                alt={tr(`Pochette de ${currentTrack.titleShort}`, `Cover for ${currentTrack.titleShort}`)}
                decoding="async"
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
                {tr(`Titre ${drawnCount}/${totalPoolCount}`, `Track ${drawnCount}/${totalPoolCount}`)}
              </span>
              <span aria-hidden="true">·</span>
              <span className={advancingNext ? 'text-emerald-300 font-semibold' : ''}>
                {advancingNext
                  ? tr(`Suivant dans ${countdownSec} s…`, `Next in ${countdownSec}s…`)
                  : isPlaying
                    ? tr('En lecture', 'Playing')
                    : currentTrack
                      ? tr('En pause', 'Paused')
                      : tr('Prêt', 'Ready')}
              </span>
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
                    {tr('Morceau mystère', 'Mystery track')}
                  </h2>
                  <p className="text-sm text-[#B4B8C2]">{tr('Mode Blind Test', 'Blind Test mode')}</p>
                </div>
              )
            ) : (
              <div className="mt-1">
                <h2 className="font-display text-lg sm:text-xl font-bold text-white">
                  {tr('En attente du tirage', 'Waiting for first draw')}
                </h2>
                <p className="text-sm text-[#B4B8C2]">
                  {isHost
                    ? tr('Tirez le premier morceau pour commencer.', 'Draw the first track to begin.')
                    : tr('L’hôte va lancer le premier extrait.', 'The host is about to play the first clip.')}
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Host Primary Actions */}
        {isHost ? (
          <div className="flex items-center gap-2 w-full sm:w-auto shrink-0">
            <div className="inline-flex items-center rounded-xl border border-white/15 bg-white/10 overflow-hidden shrink-0">
              <button
                type="button"
                onClick={() => setAutoNext((v) => !v)}
                aria-pressed={autoNext}
                title={
                  autoNext
                    ? tr(`Mode Auto-DJ activé (pause ${pauseSec}s)`, `Auto-DJ enabled (${pauseSec}s pause)`)
                    : tr('Mode Auto-DJ désactivé', 'Auto-DJ disabled')
                }
                className={`min-h-[40px] sm:min-h-[42px] inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-1.5 sm:py-2 text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  autoNext
                    ? 'bg-emerald-500/25 text-emerald-200 hover:bg-emerald-500/35'
                    : 'text-[#9CA3AF] hover:bg-white/10 hover:text-white'
                }`}
              >
                <Repeat className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" aria-hidden="true" />
                <span>Auto-DJ</span>
              </button>
              {autoNext && (
                <button
                  type="button"
                  onClick={() => {
                    const idx = AUTO_DJ_PAUSES.indexOf(pauseSec);
                    setPauseSec(AUTO_DJ_PAUSES[(idx + 1) % AUTO_DJ_PAUSES.length]);
                  }}
                  aria-label={tr(
                    `Changer la pause entre deux morceaux, actuellement ${pauseSec} secondes`,
                    `Change pause between tracks, currently ${pauseSec} seconds`
                  )}
                  title={tr(
                    'Changer la pause entre deux morceaux (3s / 5s / 8s)',
                    'Change pause between tracks (3s / 5s / 8s)'
                  )}
                  className="min-h-[40px] sm:min-h-[42px] px-2.5 border-l border-emerald-400/25 bg-emerald-500/15 hover:bg-emerald-500/30 font-mono text-[11px] sm:text-xs font-bold text-emerald-100 tabular-nums cursor-pointer"
                >
                  {pauseSec}s
                </button>
              )}
            </div>
            {blindMode && currentTrack && (
              <button
                type="button"
                aria-pressed={revealed}
                onClick={() => onToggleReveal(!revealed)}
                className="min-h-[40px] sm:min-h-[42px] flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 sm:gap-2 px-3 sm:px-3.5 py-1.5 sm:py-2 rounded-xl border border-white/15 bg-white/10 hover:bg-white/15 text-xs sm:text-sm font-medium text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {revealed ? <EyeOff className="w-3.5 h-3.5 sm:w-4 sm:h-4" aria-hidden="true" /> : <Eye className="w-3.5 h-3.5 sm:w-4 sm:h-4" aria-hidden="true" />}
                {revealed ? tr('Masquer', 'Hide') : tr('Révéler', 'Reveal')}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                cancelAutoNext();
                onDrawNext();
              }}
              disabled={drawnCount >= totalPoolCount}
              className="min-h-[40px] sm:min-h-[42px] flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 sm:gap-2 px-3.5 sm:px-5 py-1.5 sm:py-2 rounded-xl bg-[#047857] hover:bg-[#065F46] disabled:opacity-40 text-xs sm:text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer active:scale-[0.98]"
            >
              <SkipForward className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" aria-hidden="true" />
              {drawnCount === 0 ? tr('Tirer le 1er titre', 'Draw 1st track') : tr('Morceau suivant', 'Next track')}
            </button>
          </div>
        ) : (
          playerAudioEnabled && (
            <button
              type="button"
              aria-pressed={localListenEnabled}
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
              className="min-h-[40px] sm:min-h-[42px] inline-flex items-center justify-center gap-2 px-3.5 sm:px-4 py-1.5 sm:py-2 rounded-xl border border-white/15 bg-white/10 hover:bg-white/15 text-xs sm:text-sm font-medium text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {localListenEnabled ? (
                <>
                  <Volume2 className="w-4 h-4 text-[#10B981]" aria-hidden="true" />
                  {tr('Audio actif ici', 'Audio on here')}
                </>
              ) : (
                <>
                  <VolumeX className="w-4 h-4 text-[#9CA3AF]" aria-hidden="true" />
                  {tr('Écouter ici', 'Listen here')}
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
                {tr('Appuyez pour activer le son.', 'Tap to enable audio.')}
              </span>
              <button
                type="button"
                onClick={handleTogglePlay}
                className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-[#047857] hover:bg-[#065F46] text-xs font-semibold text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                {tr('Activer le son', 'Enable audio')}
              </button>
            </div>
          )}

          {audioError && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-500/15 border border-amber-500/30 px-3.5 py-2 text-xs text-amber-200">
              <span>{tr('Cet extrait Deezer n’a pas pu se charger.', 'This Deezer preview could not load.')}</span>
              {isHost && (
                <button
                  type="button"
                  onClick={() => {
                    cancelAutoNext();
                    onDrawNext();
                  }}
                  className="underline font-medium whitespace-nowrap cursor-pointer"
                >
                  {tr('Passer au suivant', 'Skip to next')}
                </button>
              )}
            </div>
          )}

          {countdownSec !== null && (
            <div className="flex items-center justify-between gap-2.5 rounded-xl bg-emerald-500/15 border border-emerald-400/35 px-3.5 py-2 text-xs text-emerald-100">
              <span className="font-semibold tabular-nums">
                {tr(`Prochain morceau dans ${countdownSec} s…`, `Next track in ${countdownSec}s…`)}
              </span>
              <button
                type="button"
                onClick={cancelAutoNext}
                className="underline font-semibold text-white hover:text-emerald-200 whitespace-nowrap cursor-pointer"
              >
                {tr('Annuler', 'Cancel')}
              </button>
            </div>
          )}

          <div className="flex items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={handleTogglePlay}
              aria-label={isPlaying ? tr('Mettre en pause', 'Pause') : tr('Lire l’extrait', 'Play clip')}
              className="h-10 w-10 sm:h-11 sm:w-11 rounded-xl bg-white text-[#14161B] hover:bg-gray-100 flex items-center justify-center transition-colors shrink-0 cursor-pointer"
            >
              {isPlaying ? <Pause className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" /> : <Play className="w-4 h-4 sm:w-5 sm:h-5 ml-0.5" aria-hidden="true" />}
            </button>

            <button
              type="button"
              onClick={() => {
                clipEndedForTrackRef.current = false;
                handleReplay();
              }}
              aria-label={tr('Réécouter depuis le début', 'Replay from start')}
              className="h-10 w-10 sm:h-11 sm:w-11 rounded-xl bg-white/10 hover:bg-white/15 text-white flex items-center justify-center transition-colors shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" aria-hidden="true" />
            </button>

            <div className="flex-1 flex items-center gap-2 sm:gap-2.5 min-w-0">
              <span className="text-[11px] sm:text-xs font-mono tabular-nums text-[#9CA3AF] w-8 sm:w-9 text-right shrink-0">
                {formatSeconds(Math.min(currentTime, effectiveDuration))}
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
                  max={effectiveDuration || 30}
                  step={0.1}
                  value={Math.min(currentTime, effectiveDuration)}
                  onChange={handleSeek}
                  aria-label={tr("Position dans l'extrait", 'Clip seek position')}
                  className="absolute inset-0 w-full opacity-0 cursor-pointer"
                />
              </div>
              <span className="text-[11px] sm:text-xs font-mono tabular-nums text-[#9CA3AF] w-8 sm:w-9 shrink-0">
                {formatSeconds(effectiveDuration)}
              </span>
            </div>

            {isHost && (
              <div
                className="hidden md:flex items-center gap-0.5 p-0.5 rounded-lg bg-white/10 shrink-0"
                role="group"
                aria-label={tr("Durée d'extrait", 'Clip duration')}
              >
                {CLIP_DURATIONS.map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    aria-pressed={activeClipDuration === sec}
                    onClick={() => {
                      clipEndedForTrackRef.current = false;
                      setActiveClipDuration(sec);
                    }}
                    className={`min-h-[34px] px-2.5 py-1 rounded-md font-mono text-[11px] font-semibold transition-colors cursor-pointer ${
                      activeClipDuration === sec
                        ? 'bg-[#047857] text-white'
                        : 'text-[#B4B8C2] hover:text-white'
                    }`}
                  >
                    {sec}s
                  </button>
                ))}
              </div>
            )}

            <div className="hidden sm:flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                aria-label={muted ? tr('Réactiver le son', 'Unmute') : tr('Couper le son', 'Mute')}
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
          {tr('Audio sur l’appareil de l’hôte.', 'Audio is playing on the host’s device.')}
        </p>
      )}
    </section>
  );
};
