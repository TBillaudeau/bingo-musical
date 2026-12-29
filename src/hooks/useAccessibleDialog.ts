import {useEffect, useRef} from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

let activeDialogCount = 0;
let savedBodyOverflow = '';

interface UseAccessibleDialogOptions {
  open: boolean;
  onClose: () => void;
  allowEscape?: () => boolean;
}

export function useAccessibleDialog<T extends HTMLElement = HTMLDivElement>({
  open,
  onClose,
  allowEscape,
}: UseAccessibleDialogOptions) {
  const containerRef = useRef<T | null>(null);
  const onCloseRef = useRef(onClose);
  const allowEscapeRef = useRef(allowEscape);
  onCloseRef.current = onClose;
  allowEscapeRef.current = allowEscape;

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;

    if (activeDialogCount === 0) {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    activeDialogCount += 1;

    const previouslyFocused = document.activeElement as HTMLElement | null;
    const container = containerRef.current;

    const rafId = window.requestAnimationFrame(() => {
      const node = containerRef.current;
      if (!node) return;
      if (node.contains(document.activeElement)) return;
      const focusables = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => el.offsetParent !== null
      );
      if (focusables.length > 0) {
        focusables[0].focus({preventScroll: true});
      } else {
        node.focus({preventScroll: true});
      }
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (allowEscapeRef.current && !allowEscapeRef.current()) return;
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (e.key !== 'Tab') return;
      const node = containerRef.current ?? container;
      if (!node) return;
      const focusables = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => el.offsetParent !== null
      );
      if (focusables.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (e.shiftKey) {
        if (!active || active === first || !node.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (!active || active === last || !node.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      activeDialogCount = Math.max(0, activeDialogCount - 1);
      if (activeDialogCount === 0) {
        document.body.style.overflow = savedBodyOverflow;
      }
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', handleKeyDown, true);
      if (previouslyFocused && typeof previouslyFocused.focus === 'function' && previouslyFocused.isConnected) {
        previouslyFocused.focus({preventScroll: true});
      }
    };
  }, [open]);

  return containerRef;
}
