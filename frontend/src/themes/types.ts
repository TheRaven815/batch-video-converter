export type ThemeMode = 'dark' | 'light';
export type ThemeRadius = 'sharp' | 'balanced' | 'rounded';

export interface ThemeTokens {
  canvas: string;
  surface: string;
  elevated: string;
  subtle: string;
  border: string;
  borderStrong: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  accent: string;
  accentHover: string;
  accentFg: string;
  success: string;
  warning: string;
  danger: string;
  info: string;
}

export interface ThemeDefinition {
  schemaVersion: 1;
  id: string;
  name: string;
  description: string;
  mode: ThemeMode;
  radius: ThemeRadius;
  builtin?: boolean;
  author?: string;
  tokens: ThemeTokens;
}

export const THEME_TOKEN_KEYS: ReadonlyArray<keyof ThemeTokens> = [
  'canvas',
  'surface',
  'elevated',
  'subtle',
  'border',
  'borderStrong',
  'textPrimary',
  'textSecondary',
  'textMuted',
  'accent',
  'accentHover',
  'accentFg',
  'success',
  'warning',
  'danger',
  'info',
] as const;
