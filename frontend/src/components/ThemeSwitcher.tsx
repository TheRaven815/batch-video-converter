import { useEffect, useRef, useState } from 'react';
import { Check, Monitor, Palette, Sliders } from 'lucide-react';

import { useI18n } from '../i18n';
import { useTheme } from '../themes/ThemeContext';

interface ThemeSwitcherProps {
  onSelectTheme?: (themeId: string) => void;
  onOpenSettings?: () => void;
}

export function ThemeSwitcher({ onSelectTheme, onOpenSettings }: ThemeSwitcherProps) {
  const { t } = useI18n();
  const { activeThemeId, resolvedTheme, builtInThemes, customThemes, selectTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onOutsideClick = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onOutsideClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onOutsideClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const pick = (themeId: string) => {
    selectTheme(themeId);
    onSelectTheme?.(themeId);
    setOpen(false);
  };

  return (
    <div className="theme-switcher" ref={containerRef}>
      <button
        type="button"
        className="btn btn-outline header-action theme-trigger"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={t('theme.switcherTitle')}
        title={`${t('theme.switcherTitle')}: ${resolvedTheme.name}`}
      >
        <Palette size={14} />
        <span
          className="theme-dot"
          style={{ backgroundColor: resolvedTheme.tokens.accent }}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div className="theme-menu" role="menu">
          <div className="theme-menu-section">
            <button
              type="button"
              role="menuitemradio"
              aria-checked={activeThemeId === 'system'}
              className={`theme-menu-item ${activeThemeId === 'system' ? 'active' : ''}`}
              onClick={() => pick('system')}
            >
              <Monitor size={14} className="text-muted" />
              <span className="flex-grow text-left">{t('theme.systemOption')}</span>
              {activeThemeId === 'system' && <Check size={14} className="text-accent" />}
            </button>
          </div>

          <div className="theme-menu-divider" />
          <div className="theme-menu-label">{t('theme.builtInGroup')}</div>
          <div className="theme-menu-section">
            {builtInThemes.map((theme) => (
              <button
                key={theme.id}
                type="button"
                role="menuitemradio"
                aria-checked={activeThemeId === theme.id}
                className={`theme-menu-item ${activeThemeId === theme.id ? 'active' : ''}`}
                onClick={() => pick(theme.id)}
              >
                <span className="theme-swatch-pair" aria-hidden="true">
                  <span style={{ backgroundColor: theme.tokens.canvas }} />
                  <span style={{ backgroundColor: theme.tokens.accent }} />
                </span>
                <span className="flex-grow text-left truncate">{theme.name}</span>
                {activeThemeId === theme.id && <Check size={14} className="text-accent" />}
              </button>
            ))}
          </div>

          {customThemes.length > 0 && (
            <>
              <div className="theme-menu-divider" />
              <div className="theme-menu-label">{t('theme.customGroup')}</div>
              <div className="theme-menu-section">
                {customThemes.map((theme) => (
                  <button
                    key={theme.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={activeThemeId === theme.id}
                    className={`theme-menu-item ${activeThemeId === theme.id ? 'active' : ''}`}
                    onClick={() => pick(theme.id)}
                  >
                    <span className="theme-swatch-pair" aria-hidden="true">
                      <span style={{ backgroundColor: theme.tokens.canvas }} />
                      <span style={{ backgroundColor: theme.tokens.accent }} />
                    </span>
                    <span className="flex-grow text-left truncate">{theme.name}</span>
                    {activeThemeId === theme.id && <Check size={14} className="text-accent" />}
                  </button>
                ))}
              </div>
            </>
          )}

          {onOpenSettings && (
            <>
              <div className="theme-menu-divider" />
              <button
                type="button"
                className="theme-menu-item theme-menu-manage"
                onClick={() => {
                  setOpen(false);
                  onOpenSettings();
                }}
              >
                <Sliders size={13} />
                <span>{t('theme.manageThemes')}</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
