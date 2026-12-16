import { useSyncExternalStore } from 'react';
import { setTheme } from '@ui5/webcomponents-base/dist/config/Theme.js';

// Shared with admin-shell, analytics-explorer, and ontology-studio so dark mode
// stays consistent across SAP Developers admin tools.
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
    if (v === 'sap_horizon_dark') return 'dark';
    if (v === 'sap_horizon') return 'light';
  } catch {
    // Ignore storage restrictions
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
  setTheme(theme);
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
  try {
    if (typeof localStorage !== 'undefined') {
      if (mode === 'auto') {
        localStorage.removeItem(STORAGE_KEY);
      } else {
        localStorage.setItem(STORAGE_KEY, mode === 'dark' ? 'sap_horizon_dark' : 'sap_horizon');
      }
    }
  } catch {
    // Ignore storage restrictions
  }
  applyResolved(resolveTheme(mode));
}

export function cycleThemeMode(): void {
  const order: ThemeMode[] = ['auto', 'light', 'dark'];
  const next = order[(order.indexOf(currentMode) + 1) % order.length];
  setThemeMode(next);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): ThemeSnapshot {
  return snapshot;
}

export function useHorizonTheme(): ThemeSnapshot & {
  setThemeMode: (mode: ThemeMode) => void;
  cycleThemeMode: () => void;
} {
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return {
    ...snap,
    setThemeMode,
    cycleThemeMode,
  };
}
