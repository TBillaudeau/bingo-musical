import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Fingerprint,
  Headphones,
  Loader2,
  Mic,
  MicOff,
  Music2,
  RotateCcw,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import {useI18n} from '../context/I18nContext.tsx';
import type {BingoCell} from '../types/bingo.ts';
import {
  AcousticFingerprintIndex,
  audioBufferToTargetMono,
  downsampleToTargetRate,
} from '../utils/acousticFingerprint.ts';
import {apiUrl} from '../utils/api.ts';
import {playStampSound} from '../utils/soundFx.ts';

interface AmbientAutoListenerProps {
  card: BingoCell[];
  markedIndices: number[];
  disabled?: boolean;
  isHost: boolean;
  onAutoMarkCell: (cellIndex: number) => void;
  onResetRound: () => void;
}

interface DetectionLogItem {
  id: string;
  timeLabel: string;
  matched: boolean;
  source: 'fingerprint' | 'lyric';
  title: string;
  artist: string;
  confidence?: number;
}

interface StatusBanner {
  kind: 'matched' | 'heard' | 'silent' | 'info' | 'error';
  title: string;
  detail?: string;
}

interface PendingSuggestion {
  cellIndex: number;
  title: string;
  artist: string;
  confidence: number;
  source: 'fingerprint' | 'lyric';
}

interface IdentifyApiResponse {
  musicDetected?: boolean;
  heardSong?: string;
  heardArtist?: string;
  matchedCellIndex?: number;
  suggestedCellIndex?: number;
  confidence?: number;
  reason?: string;
  error?: string;
}

const CAPTURE_DURATION_MS = 8000;
const LOCAL_SCAN_INTERVAL_MS = 2500;
const RING_BUFFER_SECONDS = 7;
const QUERY_WINDOW_SECONDS = 6;
const MIN_QUERY_SECONDS = 3.2;
const MIN_MANUAL_ANALYZE_MS = 2200;
// Tuned for real phone & laptop microphones (even across a desk)
const PEAK_RMS_THRESHOLD = 0.005;
const FRAME_RMS_THRESHOLD = 0.0035;
const MIN_SUSTAINED_RATIO = 0.2;
const BAR_COUNT = 12;

function pickSupportedAudioMime(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const preferred = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of preferred) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      if (commaIdx < 0) {
        reject(new Error('Encodage audio invalide.'));
        return;
      }
      resolve(result.slice(commaIdx + 1));
    };
    reader.onerror = () => reject(new Error('Impossible de lire l’enregistrement audio.'));
    reader.readAsDataURL(blob);
  });
}

function formatNowTime(locale: string): string {
  return new Date().toLocaleTimeString(locale, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export const AmbientAutoListener: React.FC<AmbientAutoListenerProps> = ({
  card,
  markedIndices,
  disabled = false,
  isHost,
  onAutoMarkCell,
  onResetRound,
}) => {
  const {tr, ts, isEn} = useI18n();
  const timeLocale = isEn ? 'en-US' : 'fr-FR';
  const [isListening, setIsListening] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'starting' | 'listening' | 'analyzing'>('idle');
  const [secondsLeft, setSecondsLeft] = useState<number>(Math.ceil(CAPTURE_DURATION_MS / 1000));
  const [canAnalyzeNow, setCanAnalyzeNow] = useState(false);
  const [levels, setLevels] = useState<number[]>(() => Array(BAR_COUNT).fill(0.12));
  const [statusBanner, setStatusBanner] = useState<StatusBanner | null>(null);
  const [pendingSuggestion, setPendingSuggestion] = useState<PendingSuggestion | null>(null);
  const [detections, setDetections] = useState<DetectionLogItem[]>([]);
  const [indexProgress, setIndexProgress] = useState<{done: number; total: number}>({
    done: 0,
    total: 0,
  });

  const cardSignature = useMemo(
    () => card.map((c) => (c.isFree ? 'FREE' : String(c.track?.id ?? 'NONE'))).join('|'),
    [card]
  );

  // Latest props kept in refs so async callbacks never read stale values
  const cardRef = useRef<BingoCell[]>(card);
  const markedIndicesRef = useRef<number[]>(markedIndices);
  const onAutoMarkCellRef = useRef(onAutoMarkCell);

  useEffect(() => {
    cardRef.current = card;
  }, [card]);

  useEffect(() => {
    markedIndicesRef.current = markedIndices;
    setPendingSuggestion((prev) =>
      prev && markedIndices.includes(prev.cellIndex) ? null : prev
    );
  }, [markedIndices]);

  useEffect(() => {
    onAutoMarkCellRef.current = onAutoMarkCell;
  }, [onAutoMarkCell]);

  // Persistent local Shazam-style acoustic fingerprint index for current card
  const fpIndexRef = useRef<AcousticFingerprintIndex>(new AcousticFingerprintIndex());
  const indexedSigRef = useRef<string>('');

  useEffect(() => {
    if (indexedSigRef.current && indexedSigRef.current !== cardSignature) {
      fpIndexRef.current.clear();
      setIndexProgress({done: 0, total: 0});
    }
    indexedSigRef.current = cardSignature;
  }, [cardSignature]);

  // Audio capture & loop lifecycle refs
  const activeRef = useRef(false);
  const manualForceRef = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const muteGainRef = useRef<GainNode | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const rafRef = useRef<number | null>(null);
  const cycleTimerRef = useRef<number | null>(null);
  const nextCycleTimerRef = useRef<number | null>(null);
  const countdownTimerRef = useRef<number | null>(null);
  const localScanTimerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const indexAbortRef = useRef<AbortController | null>(null);

  // Circular PCM ring buffer for local Shazam matching
  const ringBufferRef = useRef<Float32Array | null>(null);
  const ringWritePosRef = useRef<number>(0);
  const ringFilledRef = useRef<number>(0);
  const sampleRateRef = useRef<number>(44100);
  const lastLocalMatchAtRef = useRef<number>(0);

  // Signal-level metrics
  const peakRmsRef = useRef<number>(0);
  const activeFramesRef = useRef<number>(0);
  const totalFramesRef = useRef<number>(0);
  const lastSuggestedIdxRef = useRef<number>(-1);
  const mimeTypeRef = useRef<string>('');

  const remainingTrackCount = card.filter(
    (c) => !c.isFree && c.track !== null && !markedIndices.includes(c.index)
  ).length;

  const clearCycleTimers = useCallback(() => {
    if (cycleTimerRef.current !== null) {
      window.clearTimeout(cycleTimerRef.current);
      cycleTimerRef.current = null;
    }
    if (nextCycleTimerRef.current !== null) {
      window.clearTimeout(nextCycleTimerRef.current);
      nextCycleTimerRef.current = null;
    }
    if (countdownTimerRef.current !== null) {
      window.clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
  }, []);

  const stopListening = useCallback(
    (keepBanner = true) => {
      activeRef.current = false;
      manualForceRef.current = false;
      lastSuggestedIdxRef.current = -1;
      clearCycleTimers();

      if (localScanTimerRef.current !== null) {
        window.clearInterval(localScanTimerRef.current);
        localScanTimerRef.current = null;
      }

      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
      if (indexAbortRef.current) {
        indexAbortRef.current.abort();
        indexAbortRef.current = null;
      }

      if (rafRef.current !== null) {
        window.clearInterval(rafRef.current);
        rafRef.current = null;
      }

      if (recorderRef.current) {
        try {
          if (recorderRef.current.state !== 'inactive') {
            recorderRef.current.stop();
          }
        } catch {
          // Ignore recorder stop errors
        }
        recorderRef.current = null;
      }

      if (processorRef.current) {
        try {
          processorRef.current.onaudioprocess = null;
          processorRef.current.disconnect();
        } catch {
          // Ignore
        }
        processorRef.current = null;
      }

      if (muteGainRef.current) {
        try {
          muteGainRef.current.disconnect();
        } catch {
          // Ignore
        }
        muteGainRef.current = null;
      }

      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }

      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
      analyserRef.current = null;
      ringBufferRef.current = null;
      ringWritePosRef.current = 0;
      ringFilledRef.current = 0;

      setIsListening(false);
      setPhase('idle');
      setCanAnalyzeNow(false);
      setLevels(Array(BAR_COUNT).fill(0.12));
      if (!keepBanner) {
        setStatusBanner(null);
        setPendingSuggestion(null);
      }
    },
    [clearCycleTimers]
  );

  // Clean up on unmount or when game ends
  useEffect(() => {
    return () => {
      stopListening(false);
    };
  }, [stopListening]);

  useEffect(() => {
    if (disabled && activeRef.current) {
      stopListening(true);
    }
  }, [disabled, stopListening]);

  const commitAutoMark = useCallback(
    (
      cellIndex: number,
      confidence: number,
      source: 'fingerprint' | 'lyric',
      confirmedTwice = false
    ) => {
      const matchedCell = cardRef.current[cellIndex];
      if (!matchedCell || matchedCell.isFree || !matchedCell.track) return;

      const alreadyMarked = markedIndicesRef.current.includes(cellIndex);
      if (!alreadyMarked) {
        onAutoMarkCellRef.current(cellIndex);
        playStampSound();
      }

      const title = matchedCell.track.titleShort || matchedCell.track.title;
      const artist = matchedCell.track.artist;
      lastSuggestedIdxRef.current = -1;
      setPendingSuggestion(null);
      setStatusBanner({
        kind: 'matched',
        title: tr(`Coché : ${title} — ${artist}`, `Marked: ${title} — ${artist}`),
        detail:
          source === 'fingerprint'
            ? tr(`Empreinte audio (${confidence} %)`, `Audio fingerprint (${confidence}%)`)
            : confirmedTwice
              ? tr('Confirmé sur 2 écoutes', 'Confirmed across 2 listens')
              : tr(`Reconnu (${confidence} %)`, `Recognized (${confidence}%)`),
      });
      setDetections((prev) => [
        {
          id: `${Date.now()}-${cellIndex}`,
          timeLabel: formatNowTime(timeLocale),
          matched: true,
          source,
          title,
          artist,
          confidence,
        },
        ...prev.slice(0, 3),
      ]);
    },
    [tr, timeLocale]
  );

  const readRecentPcmFromRing = useCallback((maxSeconds: number): Float32Array | null => {
    const ring = ringBufferRef.current;
    const rate = sampleRateRef.current;
    if (!ring || rate <= 0) return null;

    const minSamples = Math.floor(MIN_QUERY_SECONDS * rate);
    const available = ringFilledRef.current;
    if (available < minSamples) return null;

    const wantSamples = Math.min(available, Math.floor(maxSeconds * rate));
    const out = new Float32Array(wantSamples);
    const len = ring.length;
    const writePos = ringWritePosRef.current;
    const startPos = (writePos - wantSamples + len) % len;

    if (startPos + wantSamples <= len) {
      out.set(ring.subarray(startPos, startPos + wantSamples), 0);
    } else {
      const firstPart = len - startPos;
      out.set(ring.subarray(startPos, len), 0);
      out.set(ring.subarray(0, wantSamples - firstPart), firstPart);
    }

    return out;
  }, []);

  /**
   * Layer 1: Local Shazam-style acoustic matching (runs in ~15ms, 100% free, zero API calls).
   * Returns true if a strong match was found and checked.
   */
  const runLocalFingerprintCheck = useCallback((): boolean => {
    if (!activeRef.current || fpIndexRef.current.count === 0) return false;

    const markedSet = new Set(markedIndicesRef.current);
    const unmarked = new Set<number>();
    for (const c of cardRef.current) {
      if (!c.isFree && c.track && !markedSet.has(c.index)) {
        unmarked.add(c.index);
      }
    }
    if (unmarked.size === 0) {
      setStatusBanner({
        kind: 'matched',
        title: tr('Grille complète !', 'Card complete!'),
      });
      stopListening(true);
      return true;
    }

    const rawPcm = readRecentPcmFromRing(QUERY_WINDOW_SECONDS);
    if (!rawPcm) return false;

    // Skip dead silence
    let sumSq = 0;
    for (let i = 0; i < rawPcm.length; i += 4) {
      sumSq += rawPcm[i] * rawPcm[i];
    }
    const rms = Math.sqrt(sumSq / (rawPcm.length / 4));
    if (rms < 0.0025) return false;

    const pcm11k = downsampleToTargetRate(rawPcm, sampleRateRef.current);
    const match = fpIndexRef.current.identify(pcm11k, unmarked);
    if (!match) return false;

    if (match.strong) {
      lastLocalMatchAtRef.current = Date.now();
      // Reset ring buffer so the same song window doesn't re-trigger unnecessarily
      ringFilledRef.current = 0;
      commitAutoMark(match.cellIndex, match.confidence, 'fingerprint', false);
      return true;
    }

    // Plausible acoustic match: confirm automatically if heard twice in a row, else 1-tap suggestion
    const cell = cardRef.current[match.cellIndex];
    if (cell && !cell.isFree && cell.track && !markedSet.has(match.cellIndex)) {
      if (lastSuggestedIdxRef.current === match.cellIndex) {
        lastLocalMatchAtRef.current = Date.now();
        ringFilledRef.current = 0;
        commitAutoMark(match.cellIndex, match.confidence, 'fingerprint', true);
        return true;
      }
      lastSuggestedIdxRef.current = match.cellIndex;
      const title = cell.track.titleShort || cell.track.title;
      const artist = cell.track.artist;
      setPendingSuggestion({
        cellIndex: match.cellIndex,
        title,
        artist,
        confidence: match.confidence,
        source: 'fingerprint',
      });
      setStatusBanner({
        kind: 'heard',
        title: tr(`Probable : ${title} — ${artist}`, `Likely: ${title} — ${artist}`),
        detail: tr('Confirmez ou attendez quelques secondes.', 'Confirm or wait a few seconds.'),
      });
    }

    return false;
  }, [commitAutoMark, readRecentPcmFromRing, stopListening, tr]);

  /**
   * Index all unmarked Bingo card tracks via /api/deezer/preview/:trackId in parallel batches.
   */
  const indexGridTracks = useCallback(async (audioCtx: AudioContext) => {
    const tracksToIndex = cardRef.current.filter((c) => !c.isFree && c.track !== null);
    const total = tracksToIndex.length;
    if (total === 0) return;

    const alreadyIndexed = tracksToIndex.filter((c) => fpIndexRef.current.hasCell(c.index)).length;
    setIndexProgress({done: alreadyIndexed, total});
    if (alreadyIndexed === total) return;

    const controller = new AbortController();
    indexAbortRef.current = controller;

    let doneCount = alreadyIndexed;
    const pending = tracksToIndex.filter((c) => !fpIndexRef.current.hasCell(c.index));

    // Fetch & decode 4 previews concurrently for fast startup (~2 seconds total)
    const batchSize = 4;
    for (let i = 0; i < pending.length; i += batchSize) {
      if (!activeRef.current || controller.signal.aborted) break;
      const batch = pending.slice(i, i + batchSize);
      await Promise.all(
        batch.map(async (cell) => {
          if (!cell.track || controller.signal.aborted) return;
          try {
            const resp = await fetch(apiUrl(`/api/deezer/preview/${cell.track.id}`), {
              signal: controller.signal,
            });
            if (!resp.ok) return;
            const arrayBuf = await resp.arrayBuffer();
            if (controller.signal.aborted || audioCtx.state === 'closed') return;
            const decoded = await audioCtx.decodeAudioData(arrayBuf.slice(0));
            const pcm11k = audioBufferToTargetMono(decoded);
            fpIndexRef.current.addTrack(cell.index, pcm11k);
          } catch {
            // Skip individual preview failures gracefully; Layer 2 still covers them
          } finally {
            doneCount += 1;
            if (activeRef.current) {
              setIndexProgress({done: Math.min(doneCount, total), total});
            }
          }
        })
      );
    }
  }, []);

  const startMeterLoop = useCallback(() => {
    const analyser = analyserRef.current;
    if (!analyser) return;

    if (rafRef.current !== null) {
      window.clearInterval(rafRef.current);
      rafRef.current = null;
    }

    const timeData = new Uint8Array(analyser.fftSize);
    const freqData = new Uint8Array(analyser.frequencyBinCount);

    const tick = () => {
      if (!activeRef.current || !analyserRef.current) {
        if (rafRef.current !== null) {
          window.clearInterval(rafRef.current);
          rafRef.current = null;
        }
        return;
      }

      analyser.getByteTimeDomainData(timeData);
      let sumSquares = 0;
      for (let i = 0; i < timeData.length; i++) {
        const centered = (timeData[i] - 128) / 128;
        sumSquares += centered * centered;
      }
      const rms = Math.sqrt(sumSquares / timeData.length);
      if (rms > peakRmsRef.current) {
        peakRmsRef.current = rms;
      }
      totalFramesRef.current += 1;
      if (rms >= FRAME_RMS_THRESHOLD) {
        activeFramesRef.current += 1;
      }

      // Skip visual equalizer repaints while app is in background to save battery
      if (typeof document !== 'undefined' && document.hidden) return;

      analyser.getByteFrequencyData(freqData);
      const usableBins = Math.min(freqData.length, 48);
      const step = Math.max(1, Math.floor(usableBins / BAR_COUNT));
      const nextBars: number[] = [];
      for (let b = 0; b < BAR_COUNT; b++) {
        let avg = 0;
        for (let j = 0; j < step; j++) {
          avg += freqData[b * step + j] || 0;
        }
        avg /= step * 255;
        nextBars.push(Math.max(0.1, Math.min(1, avg * 1.65 + rms * 1.1)));
      }
      setLevels(nextBars);
    };

    tick();
    rafRef.current = window.setInterval(tick, 100);
  }, []);

  const scheduleNextCycleRef = useRef<() => void>(() => {});

  /**
   * Layer 2: 8-second blind lyric/melody fallback (only sends to server if Layer 1 didn't match).
   */
  const runCaptureCycle = useCallback(() => {
    if (!activeRef.current || !streamRef.current) return;

    const markedSet = new Set(markedIndicesRef.current);
    const remaining = cardRef.current.filter(
      (c) => !c.isFree && c.track !== null && !markedSet.has(c.index)
    );

    if (remaining.length === 0) {
      setStatusBanner({
        kind: 'matched',
        title: tr('Grille complète !', 'Card complete!'),
      });
      stopListening(true);
      return;
    }

    clearCycleTimers();
    manualForceRef.current = false;
    peakRmsRef.current = 0;
    activeFramesRef.current = 0;
    totalFramesRef.current = 0;
    setPhase('listening');
    setCanAnalyzeNow(false);

    const startedAt = Date.now();
    setSecondsLeft(Math.ceil(CAPTURE_DURATION_MS / 1000));

    countdownTimerRef.current = window.setInterval(() => {
      const elapsed = Date.now() - startedAt;
      const left = Math.max(0, Math.ceil((CAPTURE_DURATION_MS - elapsed) / 1000));
      setSecondsLeft(left);
      if (elapsed >= MIN_MANUAL_ANALYZE_MS) {
        setCanAnalyzeNow(true);
      }
    }, 250);

    // If MediaRecorder isn't available (rare), Layer 1 local Shazam still runs cleanly on its interval
    if (typeof MediaRecorder === 'undefined') {
      return;
    }

    const chunks: Blob[] = [];
    const preferredMime = mimeTypeRef.current;

    let recorder: MediaRecorder;
    try {
      recorder = preferredMime
        ? new MediaRecorder(streamRef.current, {
            mimeType: preferredMime,
            audioBitsPerSecond: 64000,
          })
        : new MediaRecorder(streamRef.current);
    } catch {
      try {
        recorder = new MediaRecorder(streamRef.current);
      } catch {
        return;
      }
    }

    recorderRef.current = recorder;

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        chunks.push(ev.data);
      }
    };

    recorder.onstop = async () => {
      clearCycleTimers();
      setCanAnalyzeNow(false);

      if (!activeRef.current) return;

      const wasForced = manualForceRef.current;
      manualForceRef.current = false;

      // First try instant local Shazam fingerprint check (0 API calls!)
      if (runLocalFingerprintCheck()) {
        nextCycleTimerRef.current = window.setTimeout(() => {
          scheduleNextCycleRef.current();
        }, 1200);
        return;
      }

      // If local Shazam JUST matched within the last 6 seconds, skip redundant cloud call
      if (!wasForced && Date.now() - lastLocalMatchAtRef.current < 6000) {
        nextCycleTimerRef.current = window.setTimeout(() => {
          scheduleNextCycleRef.current();
        }, 1200);
        return;
      }

      const sustainedRatio =
        totalFramesRef.current > 0 ? activeFramesRef.current / totalFramesRef.current : 1;

      if (
        !wasForced &&
        (peakRmsRef.current < PEAK_RMS_THRESHOLD || sustainedRatio < MIN_SUSTAINED_RATIO)
      ) {
        setStatusBanner({
          kind: 'silent',
          title: tr('Son faible', 'Low audio'),
          detail: tr('Approchez-vous de la musique.', 'Move closer to the music.'),
        });
        nextCycleTimerRef.current = window.setTimeout(() => {
          scheduleNextCycleRef.current();
        }, 1200);
        return;
      }

      const rawType = recorder.mimeType || preferredMime || 'audio/webm';
      const blob = new Blob(chunks, {type: rawType});
      if (blob.size < 1000) {
        nextCycleTimerRef.current = window.setTimeout(() => {
          scheduleNextCycleRef.current();
        }, 1200);
        return;
      }

      const latestMarkedSet = new Set(markedIndicesRef.current);
      const candidates = cardRef.current
        .filter((c) => !c.isFree && c.track !== null && !latestMarkedSet.has(c.index))
        .map((c) => ({
          cellIndex: c.index,
          title: c.track!.titleShort || c.track!.title,
          artist: c.track!.artist,
        }));

      if (candidates.length === 0) {
        setStatusBanner({
          kind: 'matched',
          title: tr('Grille complète !', 'Card complete!'),
        });
        stopListening(true);
        return;
      }

      setPhase('analyzing');

      try {
        const audioBase64 = await blobToBase64(blob);
        if (!activeRef.current) return;

        const controller = new AbortController();
        abortRef.current = controller;

        const resp = await fetch(apiUrl('/api/ambient/identify'), {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            audioBase64,
            mimeType: rawType,
            candidates,
          }),
          signal: controller.signal,
        });

        abortRef.current = null;
        if (!activeRef.current) return;

        const data = (await resp.json().catch(() => ({}))) as IdentifyApiResponse;

        if (!resp.ok) {
          // Even if cloud backup hits quota/error, keep local Shazam engine running!
          if (fpIndexRef.current.count > 0) {
            setStatusBanner({
              kind: 'info',
              title: tr(
                'Empreinte audio locale active (hors-ligne)',
                'Local audio fingerprinting active (offline)'
              ),
              detail:
                typeof data.error === 'string' && data.error.trim()
                  ? ts(data.error)
                  : tr(
                      'La reconnaissance locale continue de surveiller vos titres.',
                      'Local recognition continues monitoring your card tracks.'
                    ),
            });
            nextCycleTimerRef.current = window.setTimeout(() => {
              scheduleNextCycleRef.current();
            }, resp.status === 429 ? 12000 : 5000);
            return;
          }

          setStatusBanner({
            kind: 'error',
            title: tr('Analyse interrompue', 'Analysis interrupted'),
            detail:
              typeof data.error === 'string' && data.error.trim()
                ? ts(data.error)
                : tr(
                    'Impossible d’analyser la musique pour le moment.',
                    'Unable to analyze music right now.'
                  ),
          });
          if (resp.status === 403 || resp.status === 503 || resp.status === 400) {
            stopListening(true);
            return;
          }
          nextCycleTimerRef.current = window.setTimeout(() => {
            scheduleNextCycleRef.current();
          }, 8000);
          return;
        }

        const matchedIdx =
          typeof data.matchedCellIndex === 'number' ? data.matchedCellIndex : -1;
        const suggestedIdx =
          typeof data.suggestedCellIndex === 'number' ? data.suggestedCellIndex : -1;
        const confidence = typeof data.confidence === 'number' ? data.confidence : 0;
        const heardSong = typeof data.heardSong === 'string' ? data.heardSong.trim() : '';
        const heardArtist = typeof data.heardArtist === 'string' ? data.heardArtist.trim() : '';

        if (matchedIdx >= 0) {
          commitAutoMark(matchedIdx, confidence, 'lyric', false);
        } else if (suggestedIdx >= 0) {
          const cell = cardRef.current[suggestedIdx];
          if (cell && !cell.isFree && cell.track && !markedIndicesRef.current.includes(suggestedIdx)) {
            if (lastSuggestedIdxRef.current === suggestedIdx) {
              commitAutoMark(suggestedIdx, confidence, 'lyric', true);
            } else {
              lastSuggestedIdxRef.current = suggestedIdx;
              const title = cell.track.titleShort || cell.track.title;
              const artist = cell.track.artist;
              setPendingSuggestion({
                cellIndex: suggestedIdx,
                title,
                artist,
                confidence,
                source: 'lyric',
              });
              setStatusBanner({
                kind: 'heard',
                title: tr(`Probable : ${title} — ${artist}`, `Likely: ${title} — ${artist}`),
                detail: tr('Confirmez ou attendez la 2e écoute.', 'Confirm or wait for the 2nd check.'),
              });
            }
          }
        } else if (data.musicDetected && heardSong) {
          lastSuggestedIdxRef.current = -1;
          setStatusBanner({
            kind: 'heard',
            title: tr(
              `Entendu : ${heardSong}${heardArtist ? ` — ${heardArtist}` : ''}`,
              `Heard: ${heardSong}${heardArtist ? ` — ${heardArtist}` : ''}`
            ),
            detail: tr('Absent de votre grille.', 'Not on your card.'),
          });
          setDetections((prev) => [
            {
              id: `${Date.now()}-heard`,
              timeLabel: formatNowTime(timeLocale),
              matched: false,
              source: 'lyric',
              title: heardSong,
              artist: heardArtist || tr('Artiste inconnu', 'Unknown artist'),
            },
            ...prev.slice(0, 3),
          ]);
        } else {
          setStatusBanner({
            kind: 'info',
            title: tr('Écoute en cours…', 'Listening…'),
          });
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        if (!activeRef.current) return;
      }

      if (activeRef.current) {
        nextCycleTimerRef.current = window.setTimeout(() => {
          scheduleNextCycleRef.current();
        }, 1100);
      }
    };

    try {
      recorder.start();
    } catch {
      return;
    }

    cycleTimerRef.current = window.setTimeout(() => {
      if (recorder.state === 'recording') {
        try {
          recorder.stop();
        } catch {
          // Ignore stop race
        }
      }
    }, CAPTURE_DURATION_MS);
  }, [clearCycleTimers, commitAutoMark, runLocalFingerprintCheck, stopListening, tr, timeLocale]);

  useEffect(() => {
    scheduleNextCycleRef.current = runCaptureCycle;
  }, [runCaptureCycle]);

  const handleStartListening = async () => {
    if (disabled) return;
    if (remainingTrackCount === 0) {
      setStatusBanner({
        kind: 'matched',
        title: tr('Toutes vos cases sont déjà cochées !', 'All your squares are already marked!'),
        detail: tr('Cliquez sur Crier BINGO pour valider votre carton.', 'Tap Call BINGO to validate your card.'),
      });
      return;
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setStatusBanner({
        kind: 'error',
        title: tr('Microphone non pris en charge', 'Microphone not supported'),
        detail: tr(
          'Votre navigateur ne supporte pas la capture micro en direct. Vous pouvez continuer à cocher vos cases manuellement.',
          'Your browser does not support live microphone capture. You can keep marking squares manually.'
        ),
      });
      return;
    }

    setPhase('starting');
    setPendingSuggestion(null);
    setStatusBanner({
      kind: 'info',
      title: tr('Activation du micro…', 'Starting microphone…'),
    });

    try {
      let stream: MediaStream;
      try {
        // Disable echo cancellation & noise suppression (which destroy music),
        // keep autoGainControl ON so quiet speakers/phones are clearly captured!
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: true,
          },
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({audio: true});
      }

      streamRef.current = stream;
      mimeTypeRef.current = pickSupportedAudioMime();

      const AudioContextCtor =
        window.AudioContext ||
        (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;

      let audioCtx: AudioContext | null = null;
      if (AudioContextCtor) {
        audioCtx = new AudioContextCtor();
        if (audioCtx.state === 'suspended') {
          await audioCtx.resume().catch(() => {});
        }

        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.72;
        source.connect(analyser);

        // Live PCM circular buffer for local Shazam-style acoustic fingerprinting
        sampleRateRef.current = audioCtx.sampleRate;
        const ringLen = Math.ceil(audioCtx.sampleRate * RING_BUFFER_SECONDS);
        const ring = new Float32Array(ringLen);
        ringBufferRef.current = ring;
        ringWritePosRef.current = 0;
        ringFilledRef.current = 0;

        const processor = audioCtx.createScriptProcessor(4096, 1, 1);
        const muteGain = audioCtx.createGain();
        muteGain.gain.value = 0; // Zero output so microphone never echoes to speakers

        processor.onaudioprocess = (ev) => {
          if (!activeRef.current || !ringBufferRef.current) return;
          const input = ev.inputBuffer.getChannelData(0);
          const buf = ringBufferRef.current;
          const len = buf.length;
          let pos = ringWritePosRef.current;
          for (let i = 0; i < input.length; i++) {
            buf[pos] = input[i];
            pos += 1;
            if (pos >= len) pos = 0;
          }
          ringWritePosRef.current = pos;
          ringFilledRef.current = Math.min(len, ringFilledRef.current + input.length);
        };

        source.connect(processor);
        processor.connect(muteGain);
        muteGain.connect(audioCtx.destination);

        audioCtxRef.current = audioCtx;
        analyserRef.current = analyser;
        processorRef.current = processor;
        muteGainRef.current = muteGain;
      }

      activeRef.current = true;
      setIsListening(true);
      setStatusBanner({
        kind: 'info',
        title: tr('Écoute active', 'Listening active'),
      });

      startMeterLoop();

      // Index grid Deezer previews in background while live listening starts immediately
      if (audioCtx) {
        indexGridTracks(audioCtx).catch(() => {});
      }

      // Layer 1 fast local acoustic scan loop
      localScanTimerRef.current = window.setInterval(() => {
        runLocalFingerprintCheck();
      }, LOCAL_SCAN_INTERVAL_MS);

      // Layer 2 blind lyric/melody fallback loop
      runCaptureCycle();
    } catch (err) {
      stopListening(false);
      const errName = err instanceof DOMException ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setStatusBanner({
          kind: 'error',
          title: tr('Accès au microphone refusé', 'Microphone access denied'),
          detail: tr(
            'Autorisez le micro dans les réglages du navigateur pour utiliser le cochage automatique.',
            'Allow microphone access in your browser settings to use auto-marking.'
          ),
        });
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setStatusBanner({
          kind: 'error',
          title: tr('Aucun microphone détecté', 'No microphone detected'),
          detail: tr(
            'Branchez ou activez un microphone puis réessayez.',
            'Connect or enable a microphone and try again.'
          ),
        });
      } else {
        setStatusBanner({
          kind: 'error',
          title: tr('Impossible d’accéder au microphone', 'Unable to access microphone'),
          detail: tr(
            'Vérifiez qu’aucune autre application ne bloque le micro.',
            'Make sure no other app is using the microphone.'
          ),
        });
      }
    }
  };

  const handleAnalyzeNow = () => {
    if (!activeRef.current) return;
    // Try instant local Shazam check first
    if (runLocalFingerprintCheck()) return;

    const rec = recorderRef.current;
    if (!rec || rec.state !== 'recording' || !canAnalyzeNow) return;
    manualForceRef.current = true;
    clearCycleTimers();
    try {
      rec.stop();
    } catch {
      // Ignore
    }
  };

  return (
    <section
      aria-label={tr('Mode Boîte de nuit', 'Live Club mode')}
      className="rounded-3xl bg-gradient-to-r from-[#1A1338] via-[#171232] to-[#11242B] text-[#FAF7FF] border-2 border-[#6366F1]/35 p-4 sm:p-6 shadow-[0_8px_0_rgba(19,14,41,0.22)] space-y-4"
    >
      {/* Top Row: Club Mode Title & Actions */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start sm:items-center gap-3.5 min-w-0">
          <div className="h-12 w-12 rounded-2xl bg-[#6366F1]/20 border border-[#6366F1]/40 text-indigo-300 flex items-center justify-center shrink-0">
            <Headphones className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-mono text-emerald-400 font-semibold">
              {tr('Boîte de nuit', 'Live Club')}
            </p>
            <h2 className="font-display text-base sm:text-lg font-bold text-white">
              {tr('Écoute live', 'Live listening')}
            </h2>
            <p className="text-xs text-[#B4B8C2]">
              {tr(
                'Cochez manuellement ou activez le micro pour détecter les titres.',
                'Mark squares manually or enable the mic to detect tracks automatically.'
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!isListening ? (
            <button
              type="button"
              disabled={disabled || phase === 'starting' || remainingTrackCount === 0}
              onClick={handleStartListening}
              className="flex-1 sm:flex-initial min-h-[38px] sm:min-h-[42px] inline-flex items-center justify-center gap-2 px-3.5 sm:px-4 py-1.5 sm:py-2 rounded-xl bg-[#10B981] hover:bg-[#059669] disabled:opacity-50 disabled:cursor-not-allowed text-xs sm:text-sm font-bold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {phase === 'starting' ? (
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              ) : (
                <Mic className="w-4 h-4 shrink-0" />
              )}
              <span>{tr('Écoute auto (micro)', 'Auto-listen (mic)')}</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={!canAnalyzeNow || phase === 'analyzing'}
                onClick={handleAnalyzeNow}
                className="flex-1 sm:flex-initial min-h-[38px] sm:min-h-[42px] inline-flex items-center justify-center gap-2 px-3 sm:px-3.5 py-1.5 sm:py-2 rounded-xl bg-[#6366F1] hover:bg-[#4F46E5] disabled:opacity-50 disabled:cursor-not-allowed text-xs font-bold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {phase === 'analyzing' ? (
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                ) : (
                  <Sparkles className="w-4 h-4 shrink-0" />
                )}
                <span>
                  {phase === 'analyzing' ? tr('Analyse…', 'Analyzing…') : tr('Analyser maintenant', 'Analyze now')}
                </span>
              </button>

              <button
                type="button"
                onClick={() => stopListening(true)}
                className="min-h-[38px] sm:min-h-[42px] inline-flex items-center justify-center gap-2 px-3 sm:px-3.5 py-1.5 sm:py-2 rounded-xl bg-red-500/20 hover:bg-red-500/30 border border-red-400/40 text-xs font-bold text-red-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <MicOff className="w-4 h-4 shrink-0" />
                <span>{tr('Arrêter', 'Stop')}</span>
              </button>
            </>
          )}

          {isHost && (
            <button
              type="button"
              onClick={onResetRound}
              className="min-h-[38px] sm:min-h-[42px] inline-flex items-center justify-center gap-2 px-3 sm:px-3.5 py-1.5 sm:py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" />
              <span>{tr('Nouvelle manche', 'New round')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Live Microphone Equalizer & Acoustic Fingerprint Index Status */}
      {isListening && (
        <div className="rounded-2xl bg-black/25 border border-white/10 p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex items-end gap-1 h-8 px-1 shrink-0" aria-hidden="true">
              {levels.map((lvl, idx) => (
                <span
                  key={idx}
                  className={`w-1.5 h-full rounded-full origin-bottom transition-transform duration-75 ${
                    phase === 'analyzing' ? 'bg-indigo-400' : 'bg-emerald-400'
                  }`}
                  style={{transform: `scaleY(${lvl.toFixed(2)})`}}
                />
              ))}
            </div>
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-semibold text-white flex items-center gap-1.5">
                {phase === 'analyzing' ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 text-indigo-300 animate-spin shrink-0" />
                    <span>{tr('Vérification paroles en complément…', 'Checking lyrics backup…')}</span>
                  </>
                ) : (
                  <>
                    <Volume2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>{tr('Écoute de la pièce active', 'Room audio listening active')}</span>
                  </>
                )}
              </p>
              <p className="text-xs text-[#B4B8C2] font-mono tabular-nums flex flex-wrap items-center gap-x-2">
                <span className="inline-flex items-center gap-1 text-emerald-300">
                  <Fingerprint className="w-3 h-3 shrink-0" />
                  {tr(
                    `Empreintes : ${indexProgress.done}/${indexProgress.total}`,
                    `Fingerprints: ${indexProgress.done}/${indexProgress.total}`
                  )}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {phase === 'analyzing'
                    ? tr(
                        `${remainingTrackCount} restante${remainingTrackCount > 1 ? 's' : ''}`,
                        `${remainingTrackCount} left`
                      )
                    : tr(`Relais paroles dans ${secondsLeft} s`, `Lyric check in ${secondsLeft}s`)}
                </span>
              </p>
            </div>
          </div>
        </div>
      )}

      {/* One-Tap Confirmation Bar for Medium-Confidence Detections */}
      {pendingSuggestion && (
        <div className="rounded-2xl bg-indigo-500/20 border border-indigo-400/45 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-mono text-indigo-200">
              {pendingSuggestion.source === 'fingerprint'
                ? tr(
                    `Empreinte audio à confirmer (${pendingSuggestion.confidence} %)`,
                    `Confirm audio match (${pendingSuggestion.confidence}%)`
                  )
                : tr(
                    `Détection à confirmer (${pendingSuggestion.confidence} %)`,
                    `Confirm detection (${pendingSuggestion.confidence}%)`
                  )}
            </p>
            <p className="text-sm font-bold text-white truncate">
              {pendingSuggestion.title} — {pendingSuggestion.artist}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() =>
                commitAutoMark(
                  pendingSuggestion.cellIndex,
                  pendingSuggestion.confidence,
                  pendingSuggestion.source,
                  false
                )
              }
              className="flex-1 sm:flex-initial min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#10B981] hover:bg-[#059669] text-xs font-bold text-white transition-colors whitespace-nowrap cursor-pointer"
            >
              <Check className="w-4 h-4 shrink-0" />
              <span>{tr('Cocher cette case', 'Mark this square')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                lastSuggestedIdxRef.current = -1;
                setPendingSuggestion(null);
              }}
              aria-label={tr('Ignorer cette suggestion', 'Dismiss suggestion')}
              className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-xl bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Detection Status Banner */}
      {statusBanner && (
        <div
          role={statusBanner.kind === 'error' ? 'alert' : 'status'}
          className={`rounded-2xl px-3.5 py-3 border text-xs sm:text-sm flex items-start gap-2.5 ${
            statusBanner.kind === 'matched'
              ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-100'
              : statusBanner.kind === 'error'
                ? 'bg-red-500/15 border-red-400/40 text-red-100'
                : statusBanner.kind === 'heard'
                  ? 'bg-indigo-500/15 border-indigo-400/35 text-indigo-100'
                  : 'bg-white/5 border-white/10 text-[#E5E7EB]'
          }`}
        >
          {statusBanner.kind === 'matched' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : statusBanner.kind === 'error' ? (
            <AlertCircle className="w-4 h-4 text-red-300 shrink-0 mt-0.5" />
          ) : (
            <Music2 className="w-4 h-4 text-indigo-300 shrink-0 mt-0.5" />
          )}
          <div className="min-w-0">
            <p className="font-semibold text-white">{statusBanner.title}</p>
            {statusBanner.detail && (
              <p className="mt-0.5 text-xs text-white/75 leading-relaxed">{statusBanner.detail}</p>
            )}
          </div>
        </div>
      )}

      {/* Recent Auto-Detections Log */}
      {detections.length > 0 && (
        <div className="pt-2 border-t border-white/10 space-y-1.5">
          <p className="text-[11px] font-mono text-[#9CA3AF]">
            {tr('Dernières détections micro', 'Recent mic detections')}
          </p>
          <ul className="divide-y divide-white/10">
            {detections.map((item) => (
              <li
                key={item.id}
                className="py-1.5 flex items-center justify-between gap-2 text-xs"
              >
                <div className="flex items-center gap-2 min-w-0">
                  {item.matched ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <Music2 className="w-3.5 h-3.5 text-indigo-300/80 shrink-0" />
                  )}
                  <span className="font-semibold text-white truncate">{item.title}</span>
                  <span className="text-[#B4B8C2] truncate">— {item.artist}</span>
                </div>
                <span className="font-mono text-[11px] text-[#9CA3AF] shrink-0 tabular-nums">
                  {item.matched
                    ? item.source === 'fingerprint'
                      ? tr('Empreinte · ', 'Fingerprint · ')
                      : tr('Coché · ', 'Marked · ')
                    : ''}
                  {item.timeLabel}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
};
