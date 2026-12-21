import type { ThemeId } from '../types/ultron';

export type AppearanceMode = 'light' | 'dark';

export const APPEARANCE_STORAGE_KEY = 'ultron_appearance_mode_v1';

/**
 * Returns the saved manual appearance choice if present, otherwise respects
 * the user's system color-scheme preference on first visit.
 */
export function resolveInitialAppearance(): AppearanceMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') {
      return saved;
    }
  } catch {
    // Ignore storage access errors in sandboxed iframes
  }
  try {
    if (
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches
    ) {
      return 'dark';
    }
  } catch {
    // Ignore matchMedia errors
  }
  return 'light';
}

export function hasStoredAppearancePreference(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const saved = window.localStorage.getItem(APPEARANCE_STORAGE_KEY);
    return saved === 'light' || saved === 'dark';
  } catch {
    return false;
  }
}

export function persistAppearancePreference(mode: AppearanceMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(APPEARANCE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage access errors
  }
}

/**
 * Maps Light/Dark appearance onto Firestore-validated ThemeId values so
 * cloud userSettings persistence stays 100% compatible with firestore.rules.
 */
export function appearanceToFirestoreTheme(mode: AppearanceMode): ThemeId {
  return mode === 'light' ? 'pure-daylight' : 'solar-obsidian';
}

export function firestoreThemeToAppearance(theme: ThemeId | undefined): AppearanceMode {
  return theme === 'pure-daylight' ? 'light' : 'dark';
}

export function getAccentHexForAppearance(mode: AppearanceMode): string {
  return mode === 'light' ? '#E05A2B' : '#F06A38';
}

/**
 * Synchronizes document root attributes and Tailwind `.dark` class in one atomic step.
 */
export function applyAppearanceToDocument(mode: AppearanceMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('data-appearance', mode);
  root.setAttribute('data-theme', appearanceToFirestoreTheme(mode));
  root.removeAttribute('data-studio-surface');
  root.classList.toggle('dark', mode === 'dark');
  root.style.colorScheme = mode;
  root.style.setProperty('--core-glow', getAccentHexForAppearance(mode));
}
