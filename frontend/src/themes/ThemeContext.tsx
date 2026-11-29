import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

import { BUILT_IN_THEMES } from './builtins';
import {
  applyThemeToDocument,
  importThemeJson,
  isValidThemeId,
  loadActiveThemeId,
  loadCustomThemes,
  persistActiveThemeId,
  persistCustomThemes,
  resolveTheme,
} from './registry';
import type { ThemeDefinition } from './types';

interface ThemeContextValue {
  activeThemeId: string;
  resolvedTheme: ThemeDefinition;
  builtInThemes: ReadonlyArray<ThemeDefinition>;
  customThemes: ThemeDefinition[];
  allThemes: ThemeDefinition[];
  selectTheme: (themeId: string) => void;
  saveCustomTheme: (theme: ThemeDefinition) => ThemeDefinition;
  deleteCustomTheme: (themeId: string) => void;
  importCustomTheme: (rawJson: string) => ThemeDefinition;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [customThemes, setCustomThemes] = useState<ThemeDefinition[]>(() => loadCustomThemes());
  const [activeThemeId, setActiveThemeId] = useState<string>(() => loadActiveThemeId());
  const [systemTick, setSystemTick] = useState(0);

  const resolvedTheme = useMemo(() => {
    void systemTick;
    return resolveTheme(activeThemeId, customThemes);
  }, [activeThemeId, customThemes, systemTick]);

  // Apply theme immediately on mount and whenever active or custom themes change.
  useEffect(() => {
    applyThemeToDocument(resolvedTheme);
  }, [resolvedTheme]);

  // Listen to OS color scheme changes so "system" mode updates live.
  useEffect(() => {
    if (activeThemeId !== 'system' || typeof window === 'undefined') return;
    const media = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => {
      setSystemTick((n) => n + 1);
      applyThemeToDocument(resolveTheme('system', customThemes));
    };
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [activeThemeId, customThemes]);

  const selectTheme = useCallback((themeId: string) => {
    if (!isValidThemeId(themeId)) return;
    persistActiveThemeId(themeId);
    setActiveThemeId(themeId);
  }, []);

  const saveCustomTheme = useCallback((theme: ThemeDefinition): ThemeDefinition => {
    const clean: ThemeDefinition = { ...theme, builtin: false };
    setCustomThemes((current) => {
      const exists = current.some((item) => item.id === clean.id);
      const next = exists
        ? current.map((item) => (item.id === clean.id ? clean : item))
        : [...current, clean];
      persistCustomThemes(next);
      return next;
    });
    persistActiveThemeId(clean.id);
    setActiveThemeId(clean.id);
    return clean;
  }, []);

  const deleteCustomTheme = useCallback((themeId: string) => {
    setCustomThemes((current) => {
      const next = current.filter((item) => item.id !== themeId);
      persistCustomThemes(next);
      return next;
    });
    setActiveThemeId((current) => {
      if (current !== themeId) return current;
      persistActiveThemeId('dark');
      return 'dark';
    });
  }, []);

  const importCustomTheme = useCallback(
    (rawJson: string): ThemeDefinition => {
      const imported = importThemeJson(rawJson);
      return saveCustomTheme(imported);
    },
    [saveCustomTheme],
  );

  const allThemes = useMemo(() => [...BUILT_IN_THEMES, ...customThemes], [customThemes]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      activeThemeId,
      resolvedTheme,
      builtInThemes: BUILT_IN_THEMES,
      customThemes,
      allThemes,
      selectTheme,
      saveCustomTheme,
      deleteCustomTheme,
      importCustomTheme,
    }),
    [
      activeThemeId,
      resolvedTheme,
      customThemes,
      allThemes,
      selectTheme,
      saveCustomTheme,
      deleteCustomTheme,
      importCustomTheme,
    ],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used inside ThemeProvider');
  return context;
}
