export interface SemanticToneTokens {
  readonly bg: string;
  readonly ink: string;
  readonly border: string;
}

export interface ThemePalette {
  readonly surfaceCanvas: string;
  readonly surfaceBase: string;
  readonly surfaceSubtle: string;
  readonly surfaceHover: string;
  readonly outlineSubtle: string;
  readonly outlineStrong: string;
  readonly inkPrimary: string;
  readonly inkOnAccent: string;
  readonly inkSecondary: string;
  readonly inkMuted: string;
  readonly tones: {
    readonly success: SemanticToneTokens;
    readonly warning: SemanticToneTokens;
    readonly danger: SemanticToneTokens;
    readonly info: SemanticToneTokens;
  };
}

export const LIGHT_PALETTE: ThemePalette = {
  surfaceCanvas: '#f8f8f8',
  surfaceBase: '#ffffff',
  surfaceSubtle: '#f3f3f3',
  surfaceHover: '#ececec',
  outlineSubtle: '#ededed',
  outlineStrong: '#d4d4d4',
  inkPrimary: '#171717',
  inkOnAccent: '#ffffff',
  inkSecondary: '#525252',
  inkMuted: '#737373',
  tones: {
    success: { bg: '#f0faf3', ink: '#146c43', border: '#bbf7d0' },
    warning: { bg: '#fdf8ed', ink: '#9a3412', border: '#fde68a' },
    danger: { bg: '#fff5f5', ink: '#b91c1c', border: '#fecaca' },
    info: { bg: '#f1f8fe', ink: '#0369a1', border: '#bae6fd' },
  },
};

export const DARK_PALETTE: ThemePalette = {
  surfaceCanvas: '#101419',
  surfaceBase: '#171c22',
  surfaceSubtle: '#1f262e',
  surfaceHover: '#27303a',
  outlineSubtle: '#2b3440',
  outlineStrong: '#3e4a59',
  inkPrimary: '#f3f4f6',
  inkOnAccent: '#101419',
  inkSecondary: '#c7cdd6',
  inkMuted: '#9aa4b2',
  tones: {
    success: { bg: '#0f2e1f', ink: '#6ee7b7', border: '#1e4d35' },
    warning: { bg: '#2e220d', ink: '#fcd34d', border: '#594119' },
    danger: { bg: '#331518', ink: '#fda4af', border: '#61262c' },
    info: { bg: '#112638', ink: '#7dd3fc', border: '#1f4463' },
  },
};

export type ThemePreference = 'light' | 'dark' | 'system';
export type EffectiveTheme = 'light' | 'dark';
export type DensityPreference = 'auto' | 'cozy' | 'compact';
export type EffectiveDensity = 'cozy' | 'compact';

export const THEME_STORAGE_KEY = 'nexcore.ui.theme';
export const DENSITY_STORAGE_KEY = 'nexcore.ui.density';

function parseHexColor(hex: string): readonly [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  const expanded =
    clean.length === 3
      ? clean
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : clean;

  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) {
    throw new Error(`Invalid hex color: "${hex}"`);
  }

  const r = Number.parseInt(expanded.slice(0, 2), 16);
  const g = Number.parseInt(expanded.slice(2, 4), 16);
  const b = Number.parseInt(expanded.slice(4, 6), 16);
  return [r, g, b];
}

function relativeLuminance(hex: string): number {
  const [r8, g8, b8] = parseHexColor(hex);
  const linearize = (channel: number): number => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  };
  const r = linearize(r8);
  const g = linearize(g8);
  const b = linearize(b8);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Computes the WCAG 2.2 relative contrast ratio between two hex colors (1 to 21).
 */
export function computeContrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Resolves the active effective theme ('light' | 'dark') from preference and OS hint.
 */
export function resolveEffectiveTheme(
  preference: ThemePreference,
  systemPrefersDark?: boolean,
): EffectiveTheme {
  if (preference === 'light' || preference === 'dark') {
    return preference;
  }
  if (typeof systemPrefersDark === 'boolean') {
    return systemPrefersDark ? 'dark' : 'light';
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

const TOUCH_ROUTES: ReadonlySet<string> = new Set(['pos', 'kds']);

/**
 * Resolves content density: POS/KDS (and narrow mobile viewports) default to 'cozy' (44px),
 * while back-office screens default to 'compact' (32px).
 */
export function resolveEffectiveDensity(
  route: string,
  preference: DensityPreference,
  isNarrowViewport?: boolean,
): EffectiveDensity {
  if (preference === 'cozy' || preference === 'compact') {
    return preference;
  }
  if (TOUCH_ROUTES.has(route)) {
    return 'cozy';
  }
  if (typeof isNarrowViewport === 'boolean') {
    return isNarrowViewport ? 'cozy' : 'compact';
  }
  if (typeof window !== 'undefined' && typeof window.innerWidth === 'number') {
    return window.innerWidth < 768 ? 'cozy' : 'compact';
  }
  return 'compact';
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Reads persisted theme preference safely from storage.
 */
export function readThemePreference(storage?: Pick<Storage, 'getItem'>): ThemePreference {
  const target = storage ?? getSafeStorage();
  if (!target) return 'system';
  try {
    const raw = target.getItem(THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') {
      return raw;
    }
  } catch {
    return 'system';
  }
  return 'system';
}

/**
 * Saves theme preference safely to storage.
 */
export function saveThemePreference(
  preference: ThemePreference,
  storage?: Pick<Storage, 'setItem'>,
): void {
  const target = storage ?? getSafeStorage();
  if (!target) return;
  try {
    target.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Ignore storage quota or private-mode failures.
  }
}

/**
 * Reads persisted density preference safely from storage.
 */
export function readDensityPreference(storage?: Pick<Storage, 'getItem'>): DensityPreference {
  const target = storage ?? getSafeStorage();
  if (!target) return 'auto';
  try {
    const raw = target.getItem(DENSITY_STORAGE_KEY);
    if (raw === 'auto' || raw === 'cozy' || raw === 'compact') {
      return raw;
    }
  } catch {
    return 'auto';
  }
  return 'auto';
}

/**
 * Saves density preference safely to storage.
 */
export function saveDensityPreference(
  preference: DensityPreference,
  storage?: Pick<Storage, 'setItem'>,
): void {
  const target = storage ?? getSafeStorage();
  if (!target) return;
  try {
    target.setItem(DENSITY_STORAGE_KEY, preference);
  } catch {
    // Ignore storage quota or private-mode failures.
  }
}

/**
 * Applies data-theme and data-density attributes to the document root element.
 */
export function applyThemeAndDensity(options: {
  theme: EffectiveTheme;
  density: EffectiveDensity;
  target?: HTMLElement | null;
}): void {
  const element =
    options.target ?? (typeof document !== 'undefined' ? document.documentElement : null);
  if (!element) return;
  element.setAttribute('data-theme', options.theme);
  element.setAttribute('data-density', options.density);
  element.style.colorScheme = options.theme;
}
