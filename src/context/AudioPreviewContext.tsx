import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {BingoTrack} from '../types/bingo.ts';
import {apiUrl, isDeezerPreviewExpiringSoon} from '../utils/api.ts';

interface AudioPreviewContextValue {
  playingTrack: BingoTrack | null;
  isPlaying: boolean;
  toggleTrack: (track: BingoTrack) => void;
  stopPreview: () => void;
}

const AudioPreviewContext = createContext<AudioPreviewContextValue>({
  playingTrack: null,
  isPlaying: false,
  toggleTrack: () => {},
  stopPreview: () => {},
});

// Separate high-frequency progress context so only active cover progress bars re-render on timeupdate
const AudioPreviewProgressContext = createContext<number>(0);

function getProxyPreviewUrl(trackId: number): string {
  return apiUrl(`/api/deezer/preview/${trackId}`);
}

export const AudioPreviewProvider: React.FC<{children: React.ReactNode}> = ({
  children,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playingTrackRef = useRef<BingoTrack | null>(null);
  const playAttemptIdRef = useRef(0);
  const usingProxyRef = useRef(false);
  const brokenDirectIdsRef = useRef<Set<number>>(new Set());

  const [playingTrack, setPlayingTrack] = useState<BingoTrack | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [progress, setProgress] = useState(0);

  const loadAndPlay = useCallback((track: BingoTrack, useProxy: boolean) => {
    const audio = audioRef.current;
    if (!audio) return;

    const shouldUseProxy =
      useProxy ||
      !track.preview ||
      brokenDirectIdsRef.current.has(track.id) ||
      isDeezerPreviewExpiringSoon(track.preview);
    const src = shouldUseProxy ? getProxyPreviewUrl(track.id) : track.preview;

    const attemptId = ++playAttemptIdRef.current;
    usingProxyRef.current = shouldUseProxy;
    playingTrackRef.current = track;
    setPlayingTrack(track);
    setProgress(0);

    audio.pause();
    audio.src = src;
    audio.load();

    const playPromise = audio.play();
    if (playPromise !== undefined) {
      playPromise
        .then(() => {
          if (playAttemptIdRef.current !== attemptId) return;
          setIsPlaying(true);
        })
        .catch((err) => {
          if (playAttemptIdRef.current !== attemptId) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;

          if (!usingProxyRef.current && track.id > 0) {
            brokenDirectIdsRef.current.add(track.id);
            loadAndPlay(track, true);
            return;
          }
          setIsPlaying(false);
        });
    }
  }, []);

  const stopPreview = useCallback(() => {
    playAttemptIdRef.current += 1;
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      try {
        audio.currentTime = 0;
      } catch {
        // Ignore if metadata is not loaded yet
      }
    }
    playingTrackRef.current = null;
    setIsPlaying(false);
    setPlayingTrack(null);
    setProgress(0);
  }, []);

  const toggleTrack = useCallback(
    (track: BingoTrack) => {
      const audio = audioRef.current;
      if (!audio) return;
      if (!track.preview && (!track.id || track.id <= 0)) return;

      const current = playingTrackRef.current;
      const isSameTrack = current?.id === track.id;

      if (isSameTrack && !audio.paused && !audio.ended) {
        playAttemptIdRef.current += 1;
        audio.pause();
        setIsPlaying(false);
        return;
      }

      if (
        isSameTrack &&
        !audio.error &&
        audio.readyState >= 2 &&
        !audio.ended &&
        audio.src
      ) {
        const attemptId = ++playAttemptIdRef.current;
        const playPromise = audio.play();
        if (playPromise !== undefined) {
          playPromise
            .then(() => {
              if (playAttemptIdRef.current !== attemptId) return;
              setIsPlaying(true);
            })
            .catch(() => {
              if (playAttemptIdRef.current !== attemptId) return;
              loadAndPlay(track, true);
            });
        }
        return;
      }

      loadAndPlay(track, false);
    },
    [loadAndPlay]
  );

  useEffect(() => {
    return () => {
      playAttemptIdRef.current += 1;
      audioRef.current?.pause();
    };
  }, []);

  const contextValue = useMemo(
    () => ({playingTrack, isPlaying, toggleTrack, stopPreview}),
    [playingTrack, isPlaying, toggleTrack, stopPreview]
  );

  return (
    <AudioPreviewContext.Provider value={contextValue}>
      <AudioPreviewProgressContext.Provider value={progress}>
        <audio
          ref={audioRef}
          preload="none"
          playsInline
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onTimeUpdate={() => {
            const a = audioRef.current;
            if (!a || !Number.isFinite(a.duration) || a.duration <= 0) return;
            setProgress(Math.min(1, a.currentTime / a.duration));
          }}
          onEnded={() => {
            setIsPlaying(false);
            setProgress(0);
          }}
          onError={() => {
            const current = playingTrackRef.current;
            if (current && current.id > 0 && !usingProxyRef.current) {
              brokenDirectIdsRef.current.add(current.id);
              loadAndPlay(current, true);
              return;
            }
            setIsPlaying(false);
            setProgress(0);
          }}
        />
        {children}
      </AudioPreviewProgressContext.Provider>
    </AudioPreviewContext.Provider>
  );
};

export function useAudioPreview() {
  return useContext(AudioPreviewContext);
}

export function useAudioPreviewProgress() {
  return useContext(AudioPreviewProgressContext);
}
