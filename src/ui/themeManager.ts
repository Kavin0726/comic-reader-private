import type { ThemePreference } from '../types/domain.ts';

const STORAGE_KEY = 'color-scheme';

function resolveSystemTheme(): 'light' | 'dark' {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function writeMetaContent(value: 'light dark' | 'light' | 'dark'): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (meta) {
    meta.content = value;
  }
}

/**
 * Applies the 3-state color scheme (`system` | `light` | `dark`) via `<meta name="color-scheme">`
 * and persists explicit overrides in `localStorage`.
 */
export function applyThemePreference(theme: ThemePreference): void {
  const metaContent = theme === 'system' ? 'light dark' : theme;
  writeMetaContent(metaContent);
  try {
    if (theme === 'system') {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, theme);
    }
  } catch {
    // Ignore storage access errors.
  }
}

/**
 * Returns the active stored preference plus a human-readable label for the System option.
 */
export function getSystemThemeStatusLabel(): string {
  const current = resolveSystemTheme();
  return `System (Currently ${current})`;
}

/**
 * Subscribes to cross-tab `storage` and OS `prefers-color-scheme` changes using 1 callback.
 */
export function watchThemeChanges(onChange: () => void): void {
  if (typeof window === 'undefined') return;

  const media = window.matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', () => onChange());

  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return;
    const value = event.newValue;
    const pref: ThemePreference =
      value === 'light' || value === 'dark' ? value : 'system';
    writeMetaContent(pref === 'system' ? 'light dark' : pref);
    onChange();
  });
}
