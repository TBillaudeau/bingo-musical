/**
 * Local Shazam-style Acoustic Fingerprinting Engine (Wang 2003 constellation hashing)
 * 100% free, runs locally in the browser via Web Audio PCM, zero API calls, near-zero false positives.
 */

export const TARGET_SAMPLE_RATE = 11025;
const FFT_SIZE = 1024;
const HOP_SIZE = 512; // ~46.4 ms per frame at 11025 Hz

// 6 logarithmic frequency bands covering 260 Hz – 4600 Hz (vocals, melodies, hooks)
const BANDS: readonly [number, number][] = [
  [24, 42],
  [43, 72],
  [73, 118],
  [119, 188],
  [189, 295],
  [296, 428],
];

const MIN_DT = 2; // ~93 ms
const MAX_DT = 48; // ~2.23 s
const FAN_OUT = 7;

// Precomputed Hann window & bit-reversal table for radix-2 FFT (N = 1024)
const HANN_WINDOW = new Float32Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) {
  HANN_WINDOW[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
}

const BIT_REV = new Uint16Array(FFT_SIZE);
{
  const bits = Math.log2(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    BIT_REV[i] = r;
  }
}

// Precomputed twiddle factors
const COS_TABLE = new Float32Array(FFT_SIZE / 2);
const SIN_TABLE = new Float32Array(FFT_SIZE / 2);
for (let i = 0; i < FFT_SIZE / 2; i++) {
  const angle = (-2 * Math.PI * i) / FFT_SIZE;
  COS_TABLE[i] = Math.cos(angle);
  SIN_TABLE[i] = Math.sin(angle);
}

/**
 * Downsample mono/stereo PCM to 11025 Hz mono with simple box-averaging anti-aliasing.
 */
export function downsampleToTargetRate(
  samples: Float32Array,
  sourceRate: number
): Float32Array {
  if (sourceRate <= 0 || samples.length === 0) return new Float32Array(0);
  if (Math.abs(sourceRate - TARGET_SAMPLE_RATE) < 50) {
    return samples;
  }

  const ratio = sourceRate / TARGET_SAMPLE_RATE;
  const outLen = Math.floor(samples.length / ratio);
  if (outLen <= 0) return new Float32Array(0);

  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j++) {
      sum += samples[j];
    }
    out[i] = sum / (end - start);
  }
  return out;
}

/**
 * Mix an AudioBuffer down to mono Float32Array at TARGET_SAMPLE_RATE (11025 Hz).
 */
export function audioBufferToTargetMono(buffer: AudioBuffer): Float32Array {
  const len = buffer.length;
  const channels = buffer.numberOfChannels;
  if (channels <= 0 || len === 0) return new Float32Array(0);

  let mono: Float32Array;
  if (channels === 1) {
    mono = buffer.getChannelData(0);
  } else {
    mono = new Float32Array(len);
    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.getChannelData(1);
    for (let i = 0; i < len; i++) {
      mono[i] = (ch0[i] + ch1[i]) * 0.5;
    }
  }
  return downsampleToTargetRate(mono, buffer.sampleRate);
}

function computeFftLogMagnitudes(
  pcm: Float32Array,
  offset: number,
  real: Float32Array,
  imag: Float32Array,
  magOut: Float32Array
): void {
  // Windowed + bit-reversed input copy
  for (let i = 0; i < FFT_SIZE; i++) {
    const rev = BIT_REV[i];
    real[rev] = pcm[offset + i] * HANN_WINDOW[i];
    imag[rev] = 0;
  }

  // Iterative Cooley-Tukey FFT
  for (let size = 2; size <= FFT_SIZE; size <<= 1) {
    const half = size >> 1;
    const step = FFT_SIZE / size;
    for (let i = 0; i < FFT_SIZE; i += size) {
      let k = 0;
      for (let j = i; j < i + half; j++) {
        const c = COS_TABLE[k];
        const s = SIN_TABLE[k];
        const idx2 = j + half;
        const tre = real[idx2] * c - imag[idx2] * s;
        const tim = real[idx2] * s + imag[idx2] * c;
        real[idx2] = real[j] - tre;
        imag[idx2] = imag[j] - tim;
        real[j] += tre;
        imag[j] += tim;
        k += step;
      }
    }
  }

  const halfN = FFT_SIZE >> 1;
  for (let b = 0; b < halfN; b++) {
    const re = real[b];
    const im = imag[b];
    // Log-compression equalizes phone mic / speaker EQ curves
    magOut[b] = Math.log1p(Math.sqrt(re * re + im * im) * 12);
  }
}

interface SpectralPeak {
  time: number;
  bin: number;
  strength: number;
}

export interface FingerprintHash {
  hash: number;
  time: number;
}

/**
 * Extract time-frequency constellation landmark pair hashes from 11025 Hz mono PCM.
 */
export function extractConstellationHashes(
  pcm11k: Float32Array,
  isQuery = false
): FingerprintHash[] {
  const numFrames = Math.floor((pcm11k.length - FFT_SIZE) / HOP_SIZE) + 1;
  if (numFrames < 6) return [];

  // Normalize RMS so quiet mic input matches full-scale Deezer previews identically
  let sumSq = 0;
  for (let i = 0; i < pcm11k.length; i++) {
    sumSq += pcm11k[i] * pcm11k[i];
  }
  const rms = Math.sqrt(sumSq / pcm11k.length);
  if (rms < 1e-5) return [];

  const normPcm = new Float32Array(pcm11k.length);
  const gain = Math.min(80, 0.15 / rms);
  for (let i = 0; i < pcm11k.length; i++) {
    normPcm[i] = pcm11k[i] * gain;
  }

  const halfN = FFT_SIZE >> 1;
  const real = new Float32Array(FFT_SIZE);
  const imag = new Float32Array(FFT_SIZE);
  const spec = new Float32Array(numFrames * halfN);
  const frameMag = new Float32Array(halfN);

  for (let f = 0; f < numFrames; f++) {
    computeFftLogMagnitudes(normPcm, f * HOP_SIZE, real, imag, frameMag);
    spec.set(frameMag, f * halfN);
  }

  // Pick strongest spectral peaks per band, filtered by local 2D neighborhood dominance
  const peaks: SpectralPeak[] = [];
  const maxPeaksPerFrame = isQuery ? 4 : 3;

  for (let f = 1; f < numFrames - 1; f++) {
    const rowOff = f * halfN;
    const prevOff = (f - 1) * halfN;
    const nextOff = (f + 1) * halfN;

    const frameCandidates: SpectralPeak[] = [];
    let bandMeanSum = 0;

    for (let bIdx = 0; bIdx < BANDS.length; bIdx++) {
      const [lo, hi] = BANDS[bIdx];
      let maxVal = 0;
      let maxBin = lo;
      let sum = 0;

      for (let bin = lo; bin <= hi; bin++) {
        const val = spec[rowOff + bin];
        sum += val;
        if (val > maxVal) {
          maxVal = val;
          maxBin = bin;
        }
      }

      const bandAvg = sum / (hi - lo + 1);
      bandMeanSum += bandAvg;

      // Require local maximum in both frequency and time
      if (
        maxVal > bandAvg * 1.18 &&
        maxVal > 0.22 &&
        maxVal >= spec[rowOff + maxBin - 1] &&
        maxVal >= spec[rowOff + maxBin + 1] &&
        maxVal >= spec[prevOff + maxBin] &&
        maxVal >= spec[nextOff + maxBin]
      ) {
        frameCandidates.push({
          time: f,
          bin: maxBin,
          strength: maxVal - bandAvg,
        });
      }
    }

    const globalAvg = bandMeanSum / BANDS.length;
    if (frameCandidates.length > 0 && globalAvg > 0.05) {
      frameCandidates.sort((a, b) => b.strength - a.strength);
      const keep = Math.min(maxPeaksPerFrame, frameCandidates.length);
      for (let k = 0; k < keep; k++) {
        peaks.push(frameCandidates[k]);
      }
    }
  }

  // Pair each anchor peak with nearby target peaks in time
  const hashes: FingerprintHash[] = [];
  for (let i = 0; i < peaks.length; i++) {
    const anchor = peaks[i];
    const f1 = anchor.bin & 0x1ff; // 9-bit exact FFT bin (~10.8 Hz resolution)
    let paired = 0;

    for (let j = i + 1; j < peaks.length && paired < FAN_OUT; j++) {
      const target = peaks[j];
      const dt = target.time - anchor.time;
      if (dt < MIN_DT) continue;
      if (dt > MAX_DT) break;

      const f2 = target.bin & 0x1ff;
      // 24-bit SMI integer key: 9 bits f1 + 9 bits f2 + 6 bits dt
      const hash = (f1 << 15) | (f2 << 6) | (dt & 0x3f);
      hashes.push({hash, time: anchor.time});
      paired++;
    }
  }

  return hashes;
}

export interface AcousticMatchResult {
  cellIndex: number;
  score: number;
  runnerUpScore: number;
  ratio: number;
  confidence: number;
  strong: boolean;
}

/**
 * In-memory Shazam-style inverted index holding all unmarked Bingo card tracks.
 */
export class AcousticFingerprintIndex {
  // hash -> array of packed (cellIndex << 16) | (time & 0xFFFF)
  private readonly table = new Map<number, number[]>();
  private readonly indexedCells = new Set<number>();

  get count(): number {
    return this.indexedCells.size;
  }

  hasCell(cellIndex: number): boolean {
    return this.indexedCells.has(cellIndex);
  }

  addTrack(cellIndex: number, pcm11k: Float32Array): number {
    if (this.indexedCells.has(cellIndex)) return 0;
    const hashes = extractConstellationHashes(pcm11k, false);
    if (hashes.length === 0) return 0;

    for (let i = 0; i < hashes.length; i++) {
      const {hash, time} = hashes[i];
      const packed = ((cellIndex & 0x3f) << 16) | (time & 0xffff);
      const bucket = this.table.get(hash);
      if (bucket) {
        // Cap ultra-common hashes so generic drum hits don't pollute matching
        if (bucket.length < 36) {
          bucket.push(packed);
        }
      } else {
        this.table.set(hash, [packed]);
      }
    }

    this.indexedCells.add(cellIndex);
    return hashes.length;
  }

  clear(): void {
    this.table.clear();
    this.indexedCells.clear();
  }

  /**
   * Match a live microphone PCM snippet (11025 Hz mono) against allowed unmarked cell indices.
   */
  identify(pcm11k: Float32Array, allowedCellIndices: Set<number>): AcousticMatchResult | null {
    if (this.table.size === 0 || allowedCellIndices.size === 0) return null;

    const queryHashes = extractConstellationHashes(pcm11k, true);
    if (queryHashes.length < 15) return null;

    // cellIndex -> Map<exactFrameOffset, voteCount>
    const cellHistograms = new Map<number, Map<number, number>>();

    for (let i = 0; i < queryHashes.length; i++) {
      const {hash, time: qTime} = queryHashes[i];
      const postings = this.table.get(hash);
      if (!postings) continue;

      for (let p = 0; p < postings.length; p++) {
        const packed = postings[p];
        const cellIndex = (packed >>> 16) & 0x3f;
        if (!allowedCellIndices.has(cellIndex)) continue;

        const dbTime = packed & 0xffff;
        const offset = dbTime - qTime;

        let hist = cellHistograms.get(cellIndex);
        if (!hist) {
          hist = new Map<number, number>();
          cellHistograms.set(cellIndex, hist);
        }
        hist.set(offset, (hist.get(offset) ?? 0) + 1);
      }
    }

    // Score each candidate by its peak ±1 frame (±46ms) coherent cluster AND intra-track background
    let bestCell = -1;
    let bestScore = 0;
    let bestIntraBg = 0;
    let runnerUpScore = 0;

    for (const [cellIndex, hist] of cellHistograms.entries()) {
      let cellBest = 0;
      let cellBestOffset = 0;
      for (const [offset, count] of hist.entries()) {
        const cluster =
          count + (hist.get(offset - 1) ?? 0) + (hist.get(offset + 1) ?? 0);
        if (cluster > cellBest) {
          cellBest = cluster;
          cellBestOffset = offset;
        }
      }

      // Compute strongest non-peak background offset in the SAME song (outside ±4 frames)
      let intraBg = 0;
      for (const [offset, count] of hist.entries()) {
        if (Math.abs(offset - cellBestOffset) <= 4) continue;
        const cluster =
          count + (hist.get(offset - 1) ?? 0) + (hist.get(offset + 1) ?? 0);
        if (cluster > intraBg) {
          intraBg = cluster;
        }
      }

      if (cellBest > bestScore) {
        runnerUpScore = bestScore;
        bestScore = cellBest;
        bestIntraBg = intraBg;
        bestCell = cellIndex;
      } else if (cellBest > runnerUpScore) {
        runnerUpScore = cellBest;
      }
    }

    if (bestCell < 0 || bestScore < 7) return null;

    const baseline = Math.max(1, runnerUpScore, bestIntraBg);
    const ratio = bestScore / baseline;
    const strong = bestScore >= 10 && ratio >= 2.4;
    const plausible = bestScore >= 7 && ratio >= 2.0;

    if (!strong && !plausible) return null;

    const confidence = Math.min(
      99,
      Math.round(78 + Math.min(21, (bestScore - 7) * 1.5 + (ratio - 2.0) * 4))
    );

    return {
      cellIndex: bestCell,
      score: bestScore,
      runnerUpScore: baseline,
      ratio,
      confidence,
      strong,
    };
  }
}
