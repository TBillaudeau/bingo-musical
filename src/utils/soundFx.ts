let audioCtx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const AudioContextCtor =
      window.AudioContext ||
      (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
    if (!AudioContextCtor) return null;
    audioCtx = new AudioContextCtor();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(
  freq: number,
  duration: number,
  type: OscillatorType = 'sine',
  gainPeak = 0.08,
  delay = 0
): void {
  try {
    const ctx = getCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  } catch {
    // Ignore audio context errors on restricted devices
  }
}

export function playStampSound(): void {
  playTone(520, 0.09, 'triangle', 0.09, 0);
  playTone(780, 0.11, 'sine', 0.07, 0.04);
}

export function playUnmarkSound(): void {
  playTone(320, 0.08, 'sine', 0.05, 0);
}

export function playDrawSound(): void {
  playTone(440, 0.12, 'triangle', 0.06, 0);
  playTone(587.33, 0.16, 'triangle', 0.07, 0.08);
}

export function playBingoFanfare(): void {
  const notes = [523.25, 659.25, 783.99, 1046.5];
  notes.forEach((n, idx) => {
    playTone(n, 0.28, 'triangle', 0.1, idx * 0.09);
  });
}

export function playFalseBingoSound(): void {
  playTone(310, 0.18, 'sawtooth', 0.05, 0);
  playTone(230, 0.26, 'sawtooth', 0.05, 0.14);
}
