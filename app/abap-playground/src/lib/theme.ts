import { useSyncExternalStore } from 'react';
import { setTheme } from '@ui5/webcomponents-base/dist/config/Theme.js';

// Shared with developers.sap.com studio apps (admin-shell, ontology-studio, prompt-optimizer)
const STORAGE_KEY = 'sap-tutorials-admin-theme';

export type ThemeMode = 'auto' | 'light' | 'dark';
export type ResolvedTheme = 'sap_horizon' | 'sap_horizon_dark';

interface ThemeSnapshot {
  themeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  isDark: boolean;
}

const listeners = new Set<() => void>();
let initialized = false;
let currentMode: ThemeMode = readStoredMode();
let currentResolved: ResolvedTheme = resolveTheme(currentMode);
let snapshot: ThemeSnapshot = {
  themeMode: currentMode,
  resolvedTheme: currentResolved,
  isDark: currentResolved === 'sap_horizon_dark',
};

function readStoredMode(): ThemeMode {
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    if (v === 'sap_horizon_dark' || v === 'dark') return 'dark';
    if (v === 'sap_horizon' || v === 'light') return 'light';
  } catch {
    // Ignore restricted storage
  }
  return 'auto';
}

function osPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === 'dark') return 'sap_horizon_dark';
  if (mode === 'light') return 'sap_horizon';
  return osPrefersDark() ? 'sap_horizon_dark' : 'sap_horizon';
}

function notify(): void {
  snapshot = {
    themeMode: currentMode,
    resolvedTheme: currentResolved,
    isDark: currentResolved === 'sap_horizon_dark',
  };
  for (const fn of listeners) fn();
}

function applyResolved(theme: ResolvedTheme): void {
  currentResolved = theme;
  void setTheme(theme);
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = theme === 'sap_horizon_dark' ? 'dark' : 'light';
  }
  notify();
}

export function initHorizonTheme(): void {
  if (initialized) return;
  initialized = true;
  applyResolved(resolveTheme(currentMode));
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', () => {
      if (currentMode === 'auto') {
        applyResolved(resolveTheme('auto'));
      }
    });
  }
}

export function setThemeMode(mode: ThemeMode): void {
  currentMode = mode;
  const resolved = resolveTheme(mode);
  try {
    if (mode === 'auto') {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, resolved);
    }
  } catch {
    // Ignore restricted storage
  }
  applyResolved(resolved);
}

export function cycleThemeMode(): void {
  const next: ThemeMode =
    currentMode === 'auto' ? 'light' : currentMode === 'light' ? 'dark' : 'auto';
  setThemeMode(next);
}

export function useHorizonTheme(): ThemeSnapshot & {
  setThemeMode: (m: ThemeMode) => void;
  cycleThemeMode: () => void;
} {
  const state = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => snapshot
  );
  return { ...state, setThemeMode, cycleThemeMode };
}
