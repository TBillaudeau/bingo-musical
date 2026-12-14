import {useCallback, useEffect, useState} from 'react';

export type ThemeMode = 'light' | 'dark';

const THEME_OVERRIDE_KEY = 'chronobingo_theme_override';

function getSystemTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function getSavedOverride(): ThemeMode | null {
  if (typeof window === 'undefined') return null;
  try {
    const saved = localStorage.getItem(THEME_OVERRIDE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // Ignore storage issues
  }
  return null;
}

function applyThemeToDocument(theme: ThemeMode): void {
  if (typeof document === 'undefined') return;
  const isDark = theme === 'dark';
  const bg = isDark ? '#0D0A1C' : '#F7F3FB';
  const root = document.documentElement;
  root.classList.toggle('dark', isDark);
  root.style.backgroundColor = bg;
  root.style.colorScheme = isDark ? 'dark' : 'light';
  if (document.body) {
    document.body.style.backgroundColor = bg;
  }

  const metaTheme =
    document.getElementById('theme-color-meta') ??
    document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', bg);
  }
}

export function useTheme() {
  const [override, setOverride] = useState<ThemeMode | null>(getSavedOverride);
  const [systemTheme, setSystemTheme] = useState<ThemeMode>(getSystemTheme);

  const theme: ThemeMode = override ?? systemTheme;

  // Follow phone/OS light & dark mode changes live when no manual override is set
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => {
      setSystemTheme(e.matches ? 'dark' : 'light');
    };
    setSystemTheme(mq.matches ? 'dark' : 'light');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  const toggleTheme = useCallback(() => {
    const next: ThemeMode = theme === 'dark' ? 'light' : 'dark';
    try {
      if (next === systemTheme) {
        // Switching back to the device's current theme re-enables automatic system sync
        localStorage.removeItem(THEME_OVERRIDE_KEY);
        setOverride(null);
      } else {
        localStorage.setItem(THEME_OVERRIDE_KEY, next);
        setOverride(next);
      }
    } catch {
      setOverride(next);
    }
  }, [systemTheme, theme]);

  return {theme, isDark: theme === 'dark', toggleTheme};
}
