let iosSwitchLabel: HTMLLabelElement | null = null;

function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return (
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

/**
 * Triggers native iOS 17.4+ Taptic Engine click via hidden checkbox switch inside a user gesture.
 */
function triggerIOSTaptic(): void {
  if (typeof document === 'undefined') return;
  try {
    if (!iosSwitchLabel || !document.body.contains(iosSwitchLabel)) {
      const id = 'cb-haptic-switch';
      const existing = document.getElementById(id);
      if (existing) existing.remove();

      const input = document.createElement('input');
      input.type = 'checkbox';
      input.id = id;
      input.setAttribute('switch', '');
      input.setAttribute('aria-hidden', 'true');
      input.tabIndex = -1;
      input.style.cssText =
        'position:fixed;top:-9999px;left:-9999px;opacity:0;pointer-events:none;width:1px;height:1px;';

      const label = document.createElement('label');
      label.htmlFor = id;
      label.setAttribute('aria-hidden', 'true');
      label.style.cssText =
        'position:fixed;top:-9999px;left:-9999px;opacity:0;pointer-events:none;width:1px;height:1px;';

      document.body.appendChild(input);
      document.body.appendChild(label);
      iosSwitchLabel = label;
    }
    iosSwitchLabel.click();
  } catch {
    // Ignore on unsupported browsers
  }
}

function vibratePattern(pattern: number | number[]): void {
  if (typeof navigator === 'undefined') return;
  if (typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(pattern);
      return;
    } catch {
      // Ignore restricted vibration calls
    }
  }
  if (isIOSDevice()) {
    triggerIOSTaptic();
  }
}

/** Light crisp tap when marking/unmarking a song or picking a track */
export function hapticTap(): void {
  vibratePattern(14);
}

/** Subtle micro-pulse when starting/pausing a music preview */
export function hapticPlay(): void {
  vibratePattern(10);
}

/** Celebratory burst when Bingo is validated */
export function hapticBingo(): void {
  vibratePattern([25, 45, 35, 45, 65]);
}

/** Short double buzz on false or incomplete Bingo */
export function hapticError(): void {
  vibratePattern([30, 40, 30]);
}
