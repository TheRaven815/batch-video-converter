import { BUILT_IN_THEMES } from './builtins';
import {
  THEME_TOKEN_KEYS,
  type ThemeDefinition,
  type ThemeMode,
  type ThemeRadius,
  type ThemeTokens,
} from './types';

export const ACTIVE_THEME_STORAGE_KEY = 'video-converter-active-theme-v1';
export const CUSTOM_THEMES_STORAGE_KEY = 'video-converter-custom-themes-v1';

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;
const THEME_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function normalizeHex(raw: string): string | null {
  const value = raw.trim();
  if (!HEX_COLOR_RE.test(value)) return null;
  if (value.length === 4) {
    const [, r, g, b] = value;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return value.toLowerCase();
}

export function slugifyThemeId(name: string): string {
  const cleaned = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const slug = cleaned ? `custom-${cleaned}` : `custom-${Date.now().toString(36)}`;
  return slug.slice(0, 64);
}

export function isValidThemeId(id: string): boolean {
  return THEME_SLUG_RE.test(id);
}

export function validateThemeDefinition(raw: unknown): ThemeDefinition | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
  if (!name || name.length > 60) return null;

  const rawId =
    typeof candidate.id === 'string' && isValidThemeId(candidate.id.trim())
      ? candidate.id.trim()
      : slugifyThemeId(name);

  const mode: ThemeMode = candidate.mode === 'light' ? 'light' : 'dark';
  const radius: ThemeRadius =
    candidate.radius === 'sharp' || candidate.radius === 'rounded' ? candidate.radius : 'balanced';
  const description =
    typeof candidate.description === 'string' ? candidate.description.trim().slice(0, 140) : '';
  const author = typeof candidate.author === 'string' ? candidate.author.trim().slice(0, 60) : '';

  const rawTokens = candidate.tokens;
  if (!rawTokens || typeof rawTokens !== 'object') return null;
  const tokenMap = rawTokens as Record<string, unknown>;
  const fallback = mode === 'light' ? BUILT_IN_THEMES[1].tokens : BUILT_IN_THEMES[0].tokens;
  const tokens = { ...fallback } as ThemeTokens;

  for (const key of THEME_TOKEN_KEYS) {
    const val = tokenMap[key];
    if (typeof val !== 'string') continue;
    const hex = normalizeHex(val);
    if (!hex) return null;
    tokens[key] = hex;
  }

  return {
    schemaVersion: 1,
    id: rawId,
    name,
    description,
    mode,
    radius,
    builtin: false,
    ...(author ? { author } : {}),
    tokens,
  };
}

export function loadCustomThemes(): ThemeDefinition[] {
  try {
    const raw = localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const builtInIds = new Set(BUILT_IN_THEMES.map((theme) => theme.id));
    const result: ThemeDefinition[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      const valid = validateThemeDefinition(item);
      if (!valid || builtInIds.has(valid.id) || seen.has(valid.id)) continue;
      seen.add(valid.id);
      result.push(valid);
    }
    return result;
  } catch {
    return [];
  }
}

export function persistCustomThemes(themes: ThemeDefinition[]): void {
  const sanitized = themes.map((theme) => ({ ...theme, builtin: false }));
  localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, JSON.stringify(sanitized));
}

export function loadActiveThemeId(): string {
  const stored = localStorage.getItem(ACTIVE_THEME_STORAGE_KEY);
  if (stored && isValidThemeId(stored)) return stored;
  return 'dark';
}

export function persistActiveThemeId(themeId: string): void {
  if (isValidThemeId(themeId)) {
    localStorage.setItem(ACTIVE_THEME_STORAGE_KEY, themeId);
  }
}

export function getAllThemes(
  customThemes: ThemeDefinition[] = loadCustomThemes(),
): ThemeDefinition[] {
  return [...BUILT_IN_THEMES, ...customThemes];
}

export function resolveTheme(
  themeId: string,
  customThemes: ThemeDefinition[] = loadCustomThemes(),
): ThemeDefinition {
  if (themeId === 'system') {
    const prefersLight =
      typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: light)').matches;
    return prefersLight ? BUILT_IN_THEMES[1] : BUILT_IN_THEMES[0];
  }
  const all = getAllThemes(customThemes);
  return all.find((theme) => theme.id === themeId) ?? BUILT_IN_THEMES[0];
}

const RADIUS_SCALE: Record<ThemeRadius, { sm: string; md: string; lg: string }> = {
  sharp: { sm: '0.25rem', md: '0.375rem', lg: '0.5rem' },
  balanced: { sm: '0.375rem', md: '0.625rem', lg: '0.875rem' },
  rounded: { sm: '0.5rem', md: '0.875rem', lg: '1.125rem' },
};

export function applyThemeToDocument(theme: ThemeDefinition): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const { tokens, mode, radius } = theme;
  const radii = RADIUS_SCALE[radius] ?? RADIUS_SCALE.balanced;

  root.dataset.theme = theme.id;
  root.dataset.themeMode = mode;
  root.style.colorScheme = mode;

  // Canonical semantic design tokens
  root.style.setProperty('--bg-canvas', tokens.canvas);
  root.style.setProperty('--bg-surface', tokens.surface);
  root.style.setProperty('--bg-elevated', tokens.elevated);
  root.style.setProperty('--bg-subtle', tokens.subtle);
  root.style.setProperty('--border-subtle', tokens.border);
  root.style.setProperty('--border-strong', tokens.borderStrong);
  root.style.setProperty('--text-primary', tokens.textPrimary);
  root.style.setProperty('--text-secondary', tokens.textSecondary);
  root.style.setProperty('--text-muted', tokens.textMuted);
  root.style.setProperty('--accent', tokens.accent);
  root.style.setProperty('--accent-hover', tokens.accentHover);
  root.style.setProperty('--accent-fg', tokens.accentFg);
  root.style.setProperty('--success', tokens.success);
  root.style.setProperty('--warning', tokens.warning);
  root.style.setProperty('--danger', tokens.danger);
  root.style.setProperty('--info', tokens.info);

  root.style.setProperty('--radius-sm', radii.sm);
  root.style.setProperty('--radius-md', radii.md);
  root.style.setProperty('--radius-lg', radii.lg);

  // Backward-compatible legacy token aliases
  root.style.setProperty('--zinc-950', tokens.canvas);
  root.style.setProperty('--zinc-900', tokens.surface);
  root.style.setProperty('--zinc-800', tokens.elevated);
  root.style.setProperty('--zinc-700', tokens.borderStrong);
  root.style.setProperty('--zinc-600', tokens.borderStrong);
  root.style.setProperty('--zinc-500', tokens.textMuted);
  root.style.setProperty('--zinc-400', tokens.textMuted);
  root.style.setProperty('--zinc-300', tokens.textSecondary);
  root.style.setProperty('--zinc-200', tokens.textSecondary);
  root.style.setProperty('--zinc-100', tokens.textPrimary);
  root.style.setProperty('--zinc-50', tokens.textPrimary);
  root.style.setProperty('--brand-500', tokens.accent);
  root.style.setProperty('--brand-600', tokens.accentHover);
  root.style.setProperty('--emerald-400', tokens.success);
  root.style.setProperty('--emerald-500', tokens.success);
  root.style.setProperty('--amber-400', tokens.warning);
  root.style.setProperty('--amber-500', tokens.warning);
  root.style.setProperty('--rose-400', tokens.danger);
  root.style.setProperty('--rose-500', tokens.danger);
  root.style.setProperty('--blue-400', tokens.info);
  root.style.setProperty('--blue-500', tokens.info);

  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) {
    meta.content = tokens.canvas;
  }
}

export function exportThemeJson(theme: ThemeDefinition): string {
  const payload = {
    schemaVersion: 1,
    id: theme.id,
    name: theme.name,
    description: theme.description,
    mode: theme.mode,
    radius: theme.radius,
    ...(theme.author ? { author: theme.author } : {}),
    tokens: theme.tokens,
  };
  return JSON.stringify(payload, null, 2);
}

export function importThemeJson(rawText: string): ThemeDefinition {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Invalid JSON syntax.');
  }
  const validated = validateThemeDefinition(parsed);
  if (!validated) {
    throw new Error('Theme JSON is missing a valid name or contains invalid hex colors.');
  }
  const builtInIds = new Set(BUILT_IN_THEMES.map((item) => item.id));
  if (builtInIds.has(validated.id)) {
    validated.id = slugifyThemeId(validated.name);
  }
  return validated;
}

function relativeLuminance(hex: string): number {
  const normalized = normalizeHex(hex);
  if (!normalized) return 0;
  const r = parseInt(normalized.slice(1, 3), 16) / 255;
  const g = parseInt(normalized.slice(3, 5), 16) / 255;
  const b = parseInt(normalized.slice(5, 7), 16) / 255;
  const linear = [r, g, b].map((c) =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4),
  );
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
}
