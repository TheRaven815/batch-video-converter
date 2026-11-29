import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Copy, Download, Palette, Sparkles, Upload, X } from 'lucide-react';

import { useI18n, type MessageKey } from '../i18n';
import { BUILT_IN_THEMES } from '../themes/builtins';
import {
  contrastRatio,
  exportThemeJson,
  importThemeJson,
  normalizeHex,
  slugifyThemeId,
} from '../themes/registry';
import type { ThemeDefinition, ThemeMode, ThemeRadius, ThemeTokens } from '../themes/types';
import { ModalDialog } from './ModalDialog';

interface ThemeEditorModalProps {
  open: boolean;
  initialTheme: ThemeDefinition | null;
  onClose: () => void;
  onSave: (theme: ThemeDefinition) => void;
  onToast: (message: string, kind: 'success' | 'error' | 'info') => void;
}

const SURFACE_FIELDS: ReadonlyArray<keyof ThemeTokens> = [
  'canvas',
  'surface',
  'elevated',
  'subtle',
  'border',
  'borderStrong',
];
const TEXT_FIELDS: ReadonlyArray<keyof ThemeTokens> = ['textPrimary', 'textSecondary', 'textMuted'];
const ACCENT_FIELDS: ReadonlyArray<keyof ThemeTokens> = [
  'accent',
  'accentHover',
  'accentFg',
  'success',
  'warning',
  'danger',
  'info',
];

function createBlankDraft(base: ThemeDefinition): ThemeDefinition {
  return {
    schemaVersion: 1,
    id: '',
    name: '',
    description: '',
    mode: base.mode,
    radius: base.radius,
    builtin: false,
    tokens: { ...base.tokens },
  };
}

export function ThemeEditorModal({
  open,
  initialTheme,
  onClose,
  onSave,
  onToast,
}: ThemeEditorModalProps) {
  const { t } = useI18n();
  const titleId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<ThemeDefinition>(() => createBlankDraft(BUILT_IN_THEMES[0]));
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState('');

  useEffect(() => {
    if (!open) return;
    setShowImport(false);
    setImportText('');
    setImportError('');
    if (initialTheme) {
      setDraft({
        ...initialTheme,
        id: initialTheme.builtin ? '' : initialTheme.id,
        name: initialTheme.builtin ? `${initialTheme.name} Custom` : initialTheme.name,
        builtin: false,
        tokens: { ...initialTheme.tokens },
      });
    } else {
      setDraft(createBlankDraft(BUILT_IN_THEMES[0]));
    }
  }, [initialTheme, open]);

  const textContrast = useMemo(
    () => contrastRatio(draft.tokens.textPrimary, draft.tokens.surface),
    [draft.tokens.surface, draft.tokens.textPrimary],
  );
  const accentContrast = useMemo(
    () => contrastRatio(draft.tokens.accentFg, draft.tokens.accent),
    [draft.tokens.accent, draft.tokens.accentFg],
  );

  const updateToken = (key: keyof ThemeTokens, value: string) => {
    setDraft((current) => ({
      ...current,
      tokens: { ...current.tokens, [key]: value },
    }));
  };

  const applyTemplate = (templateId: string) => {
    const found = BUILT_IN_THEMES.find((item) => item.id === templateId);
    if (!found) return;
    setDraft((current) => ({
      ...current,
      mode: found.mode,
      radius: found.radius,
      tokens: { ...found.tokens },
    }));
  };

  const buildFinalTheme = (): ThemeDefinition | null => {
    const name = draft.name.trim();
    if (!name) return null;
    const normalizedTokens = { ...draft.tokens };
    for (const [key, val] of Object.entries(normalizedTokens) as Array<
      [keyof ThemeTokens, string]
    >) {
      const hex = normalizeHex(val);
      if (!hex) return null;
      normalizedTokens[key] = hex;
    }
    return {
      schemaVersion: 1,
      id: draft.id && !draft.builtin ? draft.id : slugifyThemeId(name),
      name,
      description: draft.description.trim(),
      mode: draft.mode,
      radius: draft.radius,
      builtin: false,
      tokens: normalizedTokens,
    };
  };

  const handleSave = () => {
    const finalized = buildFinalTheme();
    if (!finalized) return;
    onSave(finalized);
    onClose();
  };

  const handleCopyJson = async () => {
    const finalized = buildFinalTheme() ?? {
      ...draft,
      id: draft.id || slugifyThemeId(draft.name || 'custom-theme'),
      name: draft.name.trim() || 'Custom Theme',
    };
    const json = exportThemeJson(finalized);
    try {
      await navigator.clipboard.writeText(json);
      onToast(t('theme.exportedToast'), 'success');
    } catch {
      onToast('Clipboard unavailable', 'error');
    }
  };

  const handleDownloadJson = () => {
    const finalized = buildFinalTheme() ?? {
      ...draft,
      id: draft.id || slugifyThemeId(draft.name || 'custom-theme'),
      name: draft.name.trim() || 'Custom Theme',
    };
    const blob = new Blob([exportThemeJson(finalized)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${finalized.id}.theme.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleImportSubmit = () => {
    setImportError('');
    try {
      const parsed = importThemeJson(importText);
      setDraft(parsed);
      setShowImport(false);
      setImportText('');
      onToast(t('theme.importedToast', { name: parsed.name }), 'info');
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Invalid theme JSON');
    }
  };

  const handleFileUpload = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = importThemeJson(text);
      setDraft(parsed);
      setShowImport(false);
      setImportError('');
      onToast(t('theme.importedToast', { name: parsed.name }), 'info');
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Invalid theme JSON');
    }
  };

  const isEditingExisting = Boolean(initialTheme && !initialTheme.builtin);
  const canSave = Boolean(draft.name.trim()) && buildFinalTheme() !== null;

  return (
    <ModalDialog open={open} onClose={onClose} labelledBy={titleId} size="xl">
      <div className="dialog-shell">
        <header className="dialog-header">
          <div className="dialog-title-group">
            <div className="dialog-icon-badge">
              <Palette size={18} />
            </div>
            <div>
              <h1 id={titleId} className="dialog-title">
                {isEditingExisting ? t('theme.editorEditTitle') : t('theme.editorCreateTitle')}
              </h1>
              <p className="dialog-subtitle">{t('theme.galleryHelp')}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => setShowImport((prev) => !prev)}
            >
              <Upload size={13} />
              <span>{t('theme.importJson')}</span>
            </button>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => void handleCopyJson()}
            >
              <Copy size={13} />
              <span>{t('theme.copyJson')}</span>
            </button>
            <button type="button" className="btn btn-outline btn-sm" onClick={handleDownloadJson}>
              <Download size={13} />
              <span>{t('theme.downloadFile')}</span>
            </button>
            <button
              type="button"
              className="btn-icon"
              onClick={onClose}
              aria-label={t('common.cancel')}
            >
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="dialog-body theme-editor-body">
          {showImport && (
            <div className="theme-import-box">
              <p className="text-xs text-muted">{t('theme.importPrompt')}</p>
              <textarea
                className="form-input font-mono theme-import-textarea"
                rows={5}
                value={importText}
                onChange={(event) => setImportText(event.target.value)}
                placeholder='{"schemaVersion": 1, "name": "My Theme", "mode": "dark", "tokens": { ... }}'
              />
              {importError && (
                <div className="form-alert-error" role="alert">
                  {importError}
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/json,.json"
                    hidden
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) void handleFileUpload(file);
                      event.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={13} />
                    <span>{t('theme.loadFile')}</span>
                  </button>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!importText.trim()}
                  onClick={handleImportSubmit}
                >
                  {t('theme.importAction')}
                </button>
              </div>
            </div>
          )}

          <div className="theme-editor-layout">
            <div className="theme-editor-controls">
              <div className="theme-meta-grid">
                <div className="form-group">
                  <label className="form-label" htmlFor="theme-editor-name">
                    {t('theme.nameLabel')}
                  </label>
                  <input
                    id="theme-editor-name"
                    className="form-input"
                    value={draft.name}
                    placeholder={t('theme.namePlaceholder')}
                    maxLength={60}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, name: event.target.value }))
                    }
                  />
                </div>
                <div className="form-group">
                  <label className="form-label" htmlFor="theme-editor-desc">
                    {t('theme.descriptionLabel')}
                  </label>
                  <input
                    id="theme-editor-desc"
                    className="form-input"
                    value={draft.description}
                    placeholder={t('theme.descriptionPlaceholder')}
                    maxLength={140}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, description: event.target.value }))
                    }
                  />
                </div>
                <div className="form-group">
                  <label className="form-label" htmlFor="theme-editor-template">
                    {t('theme.startFromTemplate')}
                  </label>
                  <select
                    id="theme-editor-template"
                    className="form-input"
                    value=""
                    onChange={(event) => event.target.value && applyTemplate(event.target.value)}
                  >
                    <option value="">—</option>
                    {BUILT_IN_THEMES.map((theme) => (
                      <option key={theme.id} value={theme.id}>
                        {theme.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-group">
                  <label className="form-label" htmlFor="theme-editor-mode">
                    {t('theme.baseModeLabel')}
                  </label>
                  <select
                    id="theme-editor-mode"
                    className="form-input"
                    value={draft.mode}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, mode: event.target.value as ThemeMode }))
                    }
                  >
                    <option value="dark">{t('theme.modeDark')}</option>
                    <option value="light">{t('theme.modeLight')}</option>
                  </select>
                </div>
                <div className="form-group">
                  <label className="form-label" htmlFor="theme-editor-radius">
                    {t('theme.radiusLabel')}
                  </label>
                  <select
                    id="theme-editor-radius"
                    className="form-input"
                    value={draft.radius}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        radius: event.target.value as ThemeRadius,
                      }))
                    }
                  >
                    <option value="sharp">{t('theme.radiusSharp')}</option>
                    <option value="balanced">{t('theme.radiusBalanced')}</option>
                    <option value="rounded">{t('theme.radiusRounded')}</option>
                  </select>
                </div>
              </div>

              <TokenColorSection
                title={t('theme.surfacesGroup')}
                fields={SURFACE_FIELDS}
                tokens={draft.tokens}
                onChange={updateToken}
              />
              <TokenColorSection
                title={t('theme.textGroup')}
                fields={TEXT_FIELDS}
                tokens={draft.tokens}
                onChange={updateToken}
              />
              <TokenColorSection
                title={t('theme.accentGroup')}
                fields={ACCENT_FIELDS}
                tokens={draft.tokens}
                onChange={updateToken}
              />
            </div>

            <div className="theme-preview-column">
              <div className="theme-preview-sticky">
                <span className="form-section-title">{t('theme.previewTitle')}</span>
                <div
                  className="theme-live-preview"
                  style={{
                    backgroundColor: draft.tokens.canvas,
                    color: draft.tokens.textPrimary,
                    borderColor: draft.tokens.border,
                    borderRadius:
                      draft.radius === 'sharp'
                        ? '0.375rem'
                        : draft.radius === 'rounded'
                          ? '1rem'
                          : '0.625rem',
                  }}
                >
                  <div
                    className="theme-preview-header"
                    style={{
                      backgroundColor: draft.tokens.surface,
                      borderBottomColor: draft.tokens.border,
                    }}
                  >
                    <span className="font-semibold text-xs">{draft.name || 'Studio Preview'}</span>
                    <span
                      className="theme-preview-pill"
                      style={{
                        backgroundColor: draft.tokens.elevated,
                        color: draft.tokens.success,
                        borderColor: draft.tokens.border,
                      }}
                    >
                      Worker OK
                    </span>
                  </div>
                  <div className="theme-preview-content">
                    <div
                      className="theme-preview-card"
                      style={{
                        backgroundColor: draft.tokens.surface,
                        borderColor: draft.tokens.border,
                      }}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold">Movie_4K.mkv</span>
                        <span className="text-2xs font-mono" style={{ color: draft.tokens.accent }}>
                          68%
                        </span>
                      </div>
                      <span className="text-2xs" style={{ color: draft.tokens.textMuted }}>
                        MP4 · H.264 · AAC
                      </span>
                      <div
                        className="theme-preview-track"
                        style={{
                          backgroundColor: draft.tokens.subtle,
                          borderColor: draft.tokens.border,
                        }}
                      >
                        <div
                          className="theme-preview-fill"
                          style={{ width: '68%', backgroundColor: draft.tokens.accent }}
                        />
                      </div>
                    </div>

                    <div className="theme-preview-badges">
                      <span
                        style={{
                          color: draft.tokens.success,
                          backgroundColor: draft.tokens.surface,
                          borderColor: draft.tokens.border,
                        }}
                      >
                        Done
                      </span>
                      <span
                        style={{
                          color: draft.tokens.warning,
                          backgroundColor: draft.tokens.surface,
                          borderColor: draft.tokens.border,
                        }}
                      >
                        Queued
                      </span>
                      <span
                        style={{
                          color: draft.tokens.danger,
                          backgroundColor: draft.tokens.surface,
                          borderColor: draft.tokens.border,
                        }}
                      >
                        Failed
                      </span>
                    </div>

                    <div className="flex gap-2">
                      <span
                        className="theme-preview-btn"
                        style={{
                          backgroundColor: draft.tokens.accent,
                          color: draft.tokens.accentFg,
                        }}
                      >
                        Queue Jobs
                      </span>
                      <span
                        className="theme-preview-btn"
                        style={{
                          backgroundColor: draft.tokens.elevated,
                          color: draft.tokens.textSecondary,
                          border: `1px solid ${draft.tokens.borderStrong}`,
                        }}
                      >
                        Cancel
                      </span>
                    </div>
                  </div>
                </div>

                <div className="contrast-readout">
                  <div className="contrast-row">
                    <span>{t('theme.contrastText')}</span>
                    <span
                      className={`contrast-pill font-mono ${textContrast >= 4.5 ? 'pass' : 'warn'}`}
                    >
                      {textContrast}:1{' '}
                      {textContrast >= 7 ? 'AAA' : textContrast >= 4.5 ? 'AA' : 'Low'}
                    </span>
                  </div>
                  <div className="contrast-row">
                    <span>{t('theme.contrastAccent')}</span>
                    <span
                      className={`contrast-pill font-mono ${accentContrast >= 4.5 ? 'pass' : 'warn'}`}
                    >
                      {accentContrast}:1{' '}
                      {accentContrast >= 7 ? 'AAA' : accentContrast >= 4.5 ? 'AA' : 'Low'}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <footer className="dialog-footer">
          <div />
          <div className="dialog-actions">
            <button type="button" className="btn btn-outline" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!canSave}
              onClick={handleSave}
            >
              <Sparkles size={14} />
              <span>{t('theme.saveAndApply')}</span>
            </button>
          </div>
        </footer>
      </div>
    </ModalDialog>
  );
}

function TokenColorSection({
  title,
  fields,
  tokens,
  onChange,
}: {
  title: string;
  fields: ReadonlyArray<keyof ThemeTokens>;
  tokens: ThemeTokens;
  onChange: (key: keyof ThemeTokens, value: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="token-section">
      <span className="form-section-title">{title}</span>
      <div className="token-grid">
        {fields.map((field) => {
          const val = tokens[field];
          const safePickerValue = normalizeHex(val) ?? '#000000';
          return (
            <div className="token-field" key={field}>
              <label className="token-label" htmlFor={`token-${field}`}>
                {t(`theme.token.${field}` as MessageKey)}
              </label>
              <div className="token-input-row">
                <input
                  type="color"
                  className="token-color-swatch"
                  value={safePickerValue}
                  aria-label={t(`theme.token.${field}` as MessageKey)}
                  onChange={(event) => onChange(field, event.target.value)}
                />
                <input
                  id={`token-${field}`}
                  type="text"
                  className="form-input font-mono token-hex-input"
                  value={val}
                  maxLength={7}
                  onChange={(event) => onChange(field, event.target.value)}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
