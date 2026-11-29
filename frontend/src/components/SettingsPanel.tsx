import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Download, Monitor, Palette, Pencil, Plus, Trash2 } from 'lucide-react';
import { updateCredentials, getSystemSettings, updateSystemSettings, setAuthToken } from '../api';
import type { SystemSettings } from '../models';
import { audioOptions, defaultSettings, subtitleOptions, videoOptions } from '../utils/constants';
import { useI18n } from '../i18n';
import { useTheme } from '../themes/ThemeContext';
import { exportThemeJson } from '../themes/registry';
import type { ThemeDefinition } from '../themes/types';
import { ThemeEditorModal } from './ThemeEditorModal';

const defaultSystemSettings: SystemSettings = {
  worker_concurrency: 1,
  worker_concurrency_limit: 1,
  default_export: {
    profile: 'h264_mp4',
    video_export: defaultSettings.video_export,
    audio_export: defaultSettings.audio_export,
    subtitle_export: defaultSettings.subtitle_export,
    subtitle_language: null,
  },
  auto_cleanup: {
    enabled: false,
    retention_days: 30,
    keep_minimum_outputs: 10,
    delete_terminal_jobs: true,
    job_retention_days: 90,
  },
  output: {
    location: 'outputs_dir',
    delete_source_after_success: false,
  },
  retry: {
    enabled: true,
    max_attempts: 3,
    initial_backoff_seconds: 10,
    max_backoff_seconds: 300,
  },
  disk_safety: { minimum_free_bytes: 536870912 },
  ui: {
    theme: 'dark',
    density: 'comfortable',
  },
};

export function SettingsPanel({
  showToast,
}: {
  showToast: (msg: string, type: 'success' | 'error' | 'info') => void;
}) {
  const { t } = useI18n();
  const themeCtx = useTheme();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [themeEditorOpen, setThemeEditorOpen] = useState(false);
  const [editingTheme, setEditingTheme] = useState<ThemeDefinition | null>(null);

  const [systemSettings, setSystemSettings] = useState<SystemSettings>(defaultSystemSettings);
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({
    queryKey: ['server', 'settings'],
    queryFn: getSystemSettings,
  });
  const settingsMutation = useMutation({
    mutationFn: updateSystemSettings,
    onSuccess: (saved) => {
      queryClient.setQueryData(['server', 'settings'], saved);
      setSystemSettings(saved);
      showToast(t('settings.updated'), 'success');
      if (saved.ui?.theme) {
        themeCtx.selectTheme(saved.ui.theme);
      }
      document.documentElement.dataset.density = saved.ui.density;
      window.dispatchEvent(
        new CustomEvent<SystemSettings>('video-converter:settings-updated', { detail: saved }),
      );
    },
    onError: (error) => {
      showToast(error instanceof Error ? error.message : t('settings.updateFailed'), 'error');
    },
  });
  const settingsLoading = settingsQuery.isLoading || settingsMutation.isPending;
  const settingsLoadError = settingsQuery.isError;

  useEffect(() => {
    if (!settingsQuery.data) return;
    setSystemSettings({
      ...defaultSystemSettings,
      ...settingsQuery.data,
      default_export: {
        ...defaultSystemSettings.default_export,
        ...settingsQuery.data.default_export,
      },
      auto_cleanup: { ...defaultSystemSettings.auto_cleanup, ...settingsQuery.data.auto_cleanup },
      output: { ...defaultSystemSettings.output, ...settingsQuery.data.output },
      ui: { ...defaultSystemSettings.ui, ...settingsQuery.data.ui },
    });
  }, [settingsQuery.data]);

  const patchSettings = (patch: Partial<SystemSettings>) => {
    setSystemSettings((current) => ({ ...current, ...patch }));
  };

  const handleSettingsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload: SystemSettings = {
      ...systemSettings,
      default_export: {
        ...systemSettings.default_export,
        subtitle_language: systemSettings.default_export.subtitle_language?.trim() || null,
      },
    };
    settingsMutation.mutate(payload);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPassword) {
      showToast(t('settings.currentPasswordRequired'), 'error');
      return;
    }
    if (!newUsername && !newPassword) {
      showToast(t('settings.newCredentialRequired'), 'error');
      return;
    }

    setLoading(true);

    try {
      await updateCredentials(currentPassword, newUsername, newPassword);
      // Changing credentials revokes all previously issued tokens server-side,
      // so drop the local session and return to the login page.
      showToast(t('settings.credentialsUpdated'), 'success');
      setAuthToken(null);
      window.location.reload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('settings.updateFailed'), 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="settings-stack">
      <form onSubmit={handleSettingsSubmit} className="settings-form">
        <div className="settings-toolbar">
          <div>
            <span className="form-section-title">{t('settings.conversionPreferences')}</span>
            <p className="settings-help">{t('settings.preferencesHelp')}</p>
          </div>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={
              settingsLoading ||
              !audioOptions[systemSettings.default_export.video_export].includes(
                systemSettings.default_export.audio_export,
              )
            }
          >
            {settingsLoading ? t('settings.wait') : t('settings.save')}
          </button>
        </div>

        {settingsLoadError && (
          <div className="form-alert-error" role="alert">
            {t('settings.loadFailed')}
          </div>
        )}

        <div className="settings-section-grid">
          <section
            className="settings-section settings-section-wide"
            aria-labelledby="processing-settings-title"
          >
            <div className="settings-section-header">
              <span className="form-section-title" id="processing-settings-title">
                {t('settings.processing')}
              </span>
              <span className="badge badge-running">
                {t('settings.activeCount', { count: systemSettings.worker_concurrency })}
              </span>
            </div>
            <div className="form-grid">
              <div className="form-group">
                <label className="form-label" htmlFor="worker-concurrency">
                  {t('settings.parallelConversions')}
                </label>
                <select
                  id="worker-concurrency"
                  className="form-input"
                  value={systemSettings.worker_concurrency}
                  onChange={(e) =>
                    patchSettings({ worker_concurrency: parseInt(e.target.value) || 1 })
                  }
                  disabled={settingsLoading}
                >
                  {Array.from(
                    { length: systemSettings.worker_concurrency_limit },
                    (_, index) => index + 1,
                  ).map((num) => (
                    <option key={num} value={num}>
                      {t('settings.jobsAtTime', { count: num })}
                    </option>
                  ))}
                </select>
                <p className="settings-help">{t('settings.concurrencyHelp')}</p>
                <p className="settings-help">
                  {t('settings.concurrencyLimit', {
                    count: systemSettings.worker_concurrency_limit,
                  })}
                </p>
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="default-profile">
                  {t('settings.defaultProfile')}
                </label>
                <select
                  id="default-profile"
                  className="form-input"
                  value={systemSettings.default_export.profile}
                  onChange={(e) =>
                    patchSettings({
                      default_export: {
                        ...systemSettings.default_export,
                        profile: e.target.value as SystemSettings['default_export']['profile'],
                      },
                    })
                  }
                  disabled={settingsLoading}
                >
                  <option value="h264_mp4">H.264 / MP4</option>
                  <option value="h264_mkv">H.264 / MKV</option>
                  <option value="h265_mp4">H.265 / MP4</option>
                  <option value="vp9_webm">VP9 / WebM</option>
                </select>
              </div>
            </div>
          </section>

          <section
            className="settings-section settings-section-wide"
            aria-labelledby="output-settings-title"
          >
            <span className="form-section-title" id="output-settings-title">
              {t('settings.outputFiles')}
            </span>
            <div className="form-grid">
              <div className="form-group">
                <label className="form-label" htmlFor="output-location">
                  {t('settings.outputDestination')}
                </label>
                <select
                  id="output-location"
                  className="form-input"
                  value={systemSettings.output.location}
                  onChange={(e) =>
                    patchSettings({
                      output: {
                        ...systemSettings.output,
                        location: e.target.value as SystemSettings['output']['location'],
                      },
                    })
                  }
                  disabled={settingsLoading}
                >
                  <option value="outputs_dir">{t('settings.outputDestinationDataRoot')}</option>
                  <option value="source_dir">{t('settings.outputDestinationSource')}</option>
                </select>
                <p className="settings-help">{t('settings.outputDestinationHelp')}</p>
                {systemSettings.output.location === 'source_dir' && (
                  <p className="settings-note settings-note-warning" role="note">
                    {t('settings.outputDestinationSourceHelp')}
                  </p>
                )}
              </div>
              <label
                className="form-toggle-row settings-toggle-row"
                htmlFor="delete-source-after-success"
              >
                <span className="form-toggle-info">
                  <p>{t('settings.deleteSourceAfterSuccess')}</p>
                  <p>{t('settings.deleteSourceAfterSuccessHelp')}</p>
                  {systemSettings.output.delete_source_after_success && (
                    <span className="settings-note settings-note-danger" role="alert">
                      {t('settings.deleteSourceWarning')}
                    </span>
                  )}
                </span>
                <input
                  id="delete-source-after-success"
                  className="form-checkbox"
                  type="checkbox"
                  checked={systemSettings.output.delete_source_after_success}
                  onChange={(e) =>
                    patchSettings({
                      output: {
                        ...systemSettings.output,
                        delete_source_after_success: e.target.checked,
                      },
                    })
                  }
                  disabled={settingsLoading}
                />
              </label>
            </div>
          </section>

          <section
            className="settings-section settings-section-wide"
            aria-labelledby="export-defaults-title"
          >
            <span className="form-section-title" id="export-defaults-title">
              {t('settings.exportDefaults')}
            </span>
            <div className="settings-fields four-columns">
              <div className="form-group">
                <label className="form-label" htmlFor="default-container">
                  {t('settings.defaultContainer')}
                </label>
                <select
                  id="default-container"
                  className="form-input"
                  value={systemSettings.default_export.video_export}
                  onChange={(e) =>
                    patchSettings({
                      default_export: {
                        ...systemSettings.default_export,
                        video_export: e.target
                          .value as SystemSettings['default_export']['video_export'],
                      },
                    })
                  }
                  disabled={settingsLoading}
                >
                  {videoOptions.map((option) => (
                    <option key={option} value={option}>
                      {option.toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="default-audio">
                  {t('settings.defaultAudio')}
                </label>
                <select
                  id="default-audio"
                  className="form-input"
                  value={systemSettings.default_export.audio_export}
                  onChange={(e) =>
                    patchSettings({
                      default_export: {
                        ...systemSettings.default_export,
                        audio_export: e.target
                          .value as SystemSettings['default_export']['audio_export'],
                      },
                    })
                  }
                  disabled={settingsLoading}
                >
                  {!audioOptions[systemSettings.default_export.video_export].includes(
                    systemSettings.default_export.audio_export,
                  ) && (
                    <option value={systemSettings.default_export.audio_export} disabled>
                      {systemSettings.default_export.audio_export.toUpperCase()}
                    </option>
                  )}
                  {audioOptions[systemSettings.default_export.video_export].map((option) => (
                    <option key={option} value={option}>
                      {option === 'copy' ? t('convert.copyOriginal') : option.toUpperCase()}
                    </option>
                  ))}
                </select>
                {!audioOptions[systemSettings.default_export.video_export].includes(
                  systemSettings.default_export.audio_export,
                ) && (
                  <p className="form-alert-error" role="alert">
                    {t('convert.incompatibleAudio')}
                  </p>
                )}
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="default-subtitle-mode">
                  {t('settings.defaultSubtitleMode')}
                </label>
                <select
                  id="default-subtitle-mode"
                  className="form-input"
                  value={systemSettings.default_export.subtitle_export}
                  onChange={(e) =>
                    patchSettings({
                      default_export: {
                        ...systemSettings.default_export,
                        subtitle_export: e.target
                          .value as SystemSettings['default_export']['subtitle_export'],
                      },
                    })
                  }
                  disabled={settingsLoading}
                >
                  {subtitleOptions.map((option) => (
                    <option key={option} value={option}>
                      {option === 'none'
                        ? t('common.none')
                        : option === 'embedded'
                          ? t('convert.embedded')
                          : t('convert.separateSrt')}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="default-subtitle-language">
                  {t('settings.defaultSubtitleLanguage')}
                </label>
                <input
                  id="default-subtitle-language"
                  className="form-input"
                  value={systemSettings.default_export.subtitle_language || ''}
                  onChange={(e) =>
                    patchSettings({
                      default_export: {
                        ...systemSettings.default_export,
                        subtitle_language: e.target.value,
                      },
                    })
                  }
                  disabled={settingsLoading}
                  placeholder={t('settings.subtitleLanguageHint')}
                />
              </div>
            </div>
          </section>

          <section className="settings-section" aria-labelledby="cleanup-settings-title">
            <span className="form-section-title" id="cleanup-settings-title">
              {t('settings.cleanup')}
            </span>
            <label className="form-toggle-row settings-toggle-row" htmlFor="auto-cleanup-enabled">
              <span className="form-toggle-info">
                <p>{t('settings.autoCleanup')}</p>
                <p>{t('settings.autoCleanupHelp')}</p>
              </span>
              <input
                id="auto-cleanup-enabled"
                className="form-checkbox"
                type="checkbox"
                checked={systemSettings.auto_cleanup.enabled}
                onChange={(e) =>
                  patchSettings({
                    auto_cleanup: { ...systemSettings.auto_cleanup, enabled: e.target.checked },
                  })
                }
                disabled={settingsLoading}
              />
            </label>
            <div className="form-grid settings-mini-grid">
              <div className="form-group">
                <label className="form-label" htmlFor="retention-days">
                  {t('settings.retentionDays')}
                </label>
                <input
                  id="retention-days"
                  type="number"
                  min={1}
                  max={365}
                  className="form-input"
                  value={systemSettings.auto_cleanup.retention_days}
                  onChange={(e) =>
                    patchSettings({
                      auto_cleanup: {
                        ...systemSettings.auto_cleanup,
                        retention_days: parseInt(e.target.value) || 30,
                      },
                    })
                  }
                  disabled={settingsLoading}
                />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="keep-minimum-outputs">
                  {t('settings.keepMinimumOutputs')}
                </label>
                <input
                  id="keep-minimum-outputs"
                  type="number"
                  min={0}
                  max={10000}
                  className="form-input"
                  value={systemSettings.auto_cleanup.keep_minimum_outputs}
                  onChange={(e) =>
                    patchSettings({
                      auto_cleanup: {
                        ...systemSettings.auto_cleanup,
                        keep_minimum_outputs: parseInt(e.target.value) || 0,
                      },
                    })
                  }
                  disabled={settingsLoading}
                />
              </div>
              <label className="form-toggle-row settings-toggle-row">
                <span className="form-toggle-info">
                  <p>{t('settings.deleteTerminalJobs')}</p>
                  <p>{t('settings.deleteTerminalJobsHelp')}</p>
                </span>
                <input
                  className="form-checkbox"
                  type="checkbox"
                  checked={systemSettings.auto_cleanup.delete_terminal_jobs ?? true}
                  onChange={(event) =>
                    patchSettings({
                      auto_cleanup: {
                        ...systemSettings.auto_cleanup,
                        delete_terminal_jobs: event.target.checked,
                      },
                    })
                  }
                />
              </label>
              <div className="form-group">
                <label className="form-label" htmlFor="job-retention-days">
                  {t('settings.jobRetentionDays')}
                </label>
                <input
                  id="job-retention-days"
                  className="form-input"
                  type="number"
                  min={1}
                  max={3650}
                  value={systemSettings.auto_cleanup.job_retention_days ?? 90}
                  onChange={(event) =>
                    patchSettings({
                      auto_cleanup: {
                        ...systemSettings.auto_cleanup,
                        job_retention_days: Number(event.target.value),
                      },
                    })
                  }
                />
              </div>
            </div>
          </section>

          <section className="settings-section" aria-labelledby="retry-settings-title">
            <span className="form-section-title" id="retry-settings-title">
              {t('settings.retrySafety')}
            </span>
            <label className="form-toggle-row settings-toggle-row">
              <span className="form-toggle-info">
                <p>{t('settings.retryFfmpeg')}</p>
                <p>{t('settings.retryHelp')}</p>
              </span>
              <input
                className="form-checkbox"
                type="checkbox"
                checked={systemSettings.retry?.enabled ?? true}
                onChange={(event) =>
                  patchSettings({
                    retry: {
                      ...(systemSettings.retry ?? defaultSystemSettings.retry!),
                      enabled: event.target.checked,
                    },
                  })
                }
              />
            </label>
            <div className="form-grid settings-mini-grid">
              <div className="form-group">
                <label className="form-label" htmlFor="retry-max-attempts">
                  {t('settings.maximumAttempts')}
                </label>
                <input
                  id="retry-max-attempts"
                  className="form-input"
                  type="number"
                  min={1}
                  max={10}
                  value={systemSettings.retry?.max_attempts ?? 3}
                  onChange={(event) =>
                    patchSettings({
                      retry: {
                        ...(systemSettings.retry ?? defaultSystemSettings.retry!),
                        max_attempts: Number(event.target.value),
                      },
                    })
                  }
                />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="minimum-disk-mb">
                  {t('settings.minimumDisk')}
                </label>
                <input
                  id="minimum-disk-mb"
                  className="form-input"
                  type="number"
                  min={0}
                  value={Math.round(
                    (systemSettings.disk_safety?.minimum_free_bytes ?? 536870912) / 1048576,
                  )}
                  onChange={(event) =>
                    patchSettings({
                      disk_safety: {
                        minimum_free_bytes: Number(event.target.value) * 1048576,
                      },
                    })
                  }
                />
              </div>
            </div>
          </section>

          <section
            className="settings-section settings-section-wide"
            aria-labelledby="appearance-settings-title"
          >
            <div className="settings-section-header">
              <div>
                <span className="form-section-title" id="appearance-settings-title">
                  {t('settings.appearance')} — {t('theme.galleryTitle')}
                </span>
                <p className="settings-help">{t('theme.galleryHelp')}</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    setEditingTheme(null);
                    setThemeEditorOpen(true);
                  }}
                >
                  <Plus size={14} />
                  <span>{t('theme.createNew')}</span>
                </button>
              </div>
            </div>

            <div className="theme-gallery-grid">
              <button
                type="button"
                className={`theme-card ${themeCtx.activeThemeId === 'system' ? 'active' : ''}`}
                onClick={() => {
                  themeCtx.selectTheme('system');
                  patchSettings({ ui: { ...systemSettings.ui, theme: 'system' } });
                }}
              >
                <div className="theme-card-preview theme-card-preview-system">
                  <Monitor size={20} />
                </div>
                <div className="theme-card-body">
                  <div className="theme-card-title-row">
                    <span className="theme-card-name">{t('theme.systemOption')}</span>
                    {themeCtx.activeThemeId === 'system' && (
                      <span className="theme-active-chip">
                        <Check size={11} />
                        <span>{t('theme.activeBadge')}</span>
                      </span>
                    )}
                  </div>
                  <p className="theme-card-desc">{t('settings.themeSystem')}</p>
                </div>
              </button>

              {themeCtx.allThemes.map((theme) => {
                const isActive = themeCtx.activeThemeId === theme.id;
                const isCustom = !theme.builtin;
                return (
                  <div
                    key={theme.id}
                    className={`theme-card ${isActive ? 'active' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      themeCtx.selectTheme(theme.id);
                      patchSettings({ ui: { ...systemSettings.ui, theme: theme.id } });
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        themeCtx.selectTheme(theme.id);
                        patchSettings({ ui: { ...systemSettings.ui, theme: theme.id } });
                      }
                    }}
                  >
                    <div
                      className="theme-card-preview"
                      style={{
                        backgroundColor: theme.tokens.canvas,
                        borderColor: theme.tokens.border,
                      }}
                    >
                      <div
                        className="theme-mini-bar"
                        style={{
                          backgroundColor: theme.tokens.surface,
                          borderBottomColor: theme.tokens.border,
                        }}
                      >
                        <span style={{ backgroundColor: theme.tokens.danger }} />
                        <span style={{ backgroundColor: theme.tokens.warning }} />
                        <span style={{ backgroundColor: theme.tokens.success }} />
                      </div>
                      <div className="theme-mini-body">
                        <div
                          className="theme-mini-surface"
                          style={{
                            backgroundColor: theme.tokens.surface,
                            borderColor: theme.tokens.border,
                          }}
                        >
                          <div
                            className="theme-mini-line"
                            style={{ backgroundColor: theme.tokens.textPrimary, width: '62%' }}
                          />
                          <div
                            className="theme-mini-line"
                            style={{ backgroundColor: theme.tokens.textMuted, width: '40%' }}
                          />
                          <div
                            className="theme-mini-accent"
                            style={{ backgroundColor: theme.tokens.accent }}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="theme-card-body">
                      <div className="theme-card-title-row">
                        <span className="theme-card-name truncate">{theme.name}</span>
                        {isActive ? (
                          <span className="theme-active-chip">
                            <Check size={11} />
                            <span>{t('theme.activeBadge')}</span>
                          </span>
                        ) : isCustom ? (
                          <span className="theme-custom-chip">{t('theme.customBadge')}</span>
                        ) : null}
                      </div>
                      <p className="theme-card-desc truncate">
                        {theme.description ||
                          (theme.mode === 'light' ? t('theme.modeLight') : t('theme.modeDark'))}
                      </p>
                      <div
                        className="theme-card-actions"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <button
                          type="button"
                          className="btn-icon theme-card-btn"
                          title={isCustom ? t('common.edit') : t('theme.cloneTheme')}
                          aria-label={isCustom ? t('common.edit') : t('theme.cloneTheme')}
                          onClick={() => {
                            setEditingTheme(theme);
                            setThemeEditorOpen(true);
                          }}
                        >
                          {isCustom ? <Pencil size={12} /> : <Copy size={12} />}
                        </button>
                        <button
                          type="button"
                          className="btn-icon theme-card-btn"
                          title={t('theme.exportJson')}
                          aria-label={t('theme.exportJson')}
                          onClick={() => {
                            const blob = new Blob([exportThemeJson(theme)], {
                              type: 'application/json',
                            });
                            const url = URL.createObjectURL(blob);
                            const link = document.createElement('a');
                            link.href = url;
                            link.download = `${theme.id}.theme.json`;
                            document.body.appendChild(link);
                            link.click();
                            link.remove();
                            URL.revokeObjectURL(url);
                          }}
                        >
                          <Download size={12} />
                        </button>
                        {isCustom && (
                          <button
                            type="button"
                            className="btn-icon theme-card-btn"
                            title={t('common.delete')}
                            aria-label={t('common.delete')}
                            onClick={() => {
                              themeCtx.deleteCustomTheme(theme.id);
                              if (systemSettings.ui.theme === theme.id) {
                                patchSettings({ ui: { ...systemSettings.ui, theme: 'dark' } });
                              }
                              showToast(t('theme.deletedToast'), 'info');
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="form-grid settings-mini-grid">
              <div className="form-group">
                <label className="form-label" htmlFor="ui-density">
                  {t('settings.density')}
                </label>
                <select
                  id="ui-density"
                  className="form-input"
                  value={systemSettings.ui.density}
                  onChange={(event) => {
                    const density = event.target.value as SystemSettings['ui']['density'];
                    document.documentElement.dataset.density = density;
                    patchSettings({
                      ui: {
                        ...systemSettings.ui,
                        density,
                      },
                    });
                  }}
                >
                  <option value="comfortable">{t('settings.densityComfortable')}</option>
                  <option value="compact">{t('settings.densityCompact')}</option>
                </select>
              </div>
              <div className="form-group">
                <span className="form-label">{t('theme.switcherTitle')}</span>
                <div className="theme-active-summary">
                  <Palette size={14} className="text-accent" />
                  <span className="text-xs text-secondary">{themeCtx.resolvedTheme.name}</span>
                  <span className="text-2xs font-mono text-muted">({themeCtx.activeThemeId})</span>
                </div>
              </div>
            </div>
          </section>
        </div>
      </form>

      <details className="settings-security-panel">
        <summary className="settings-summary">
          <span>
            <span className="form-section-title">{t('settings.security')}</span>
            <small className="settings-help">{t('settings.securityHelp')}</small>
          </span>
          <span className="settings-chevron">▼</span>
        </summary>
        <form
          onSubmit={handleSubmit}
          className="settings-fields security-fields"
          autoComplete="off"
        >
          <div className="form-group">
            <label className="form-label" htmlFor="current-password">
              {t('settings.currentPassword')}
            </label>
            <input
              id="current-password"
              type="password"
              className="form-input"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder={t('settings.currentPasswordHint')}
              disabled={loading}
              autoComplete="current-password"
              name="current-password"
            />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="new-username">
              {t('settings.newUsername')}
            </label>
            <input
              id="new-username"
              type="text"
              className="form-input"
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
              placeholder={t('settings.keepCurrentHint')}
              disabled={loading}
              autoComplete="off"
              name="new-username"
              data-lpignore="true"
            />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="new-password">
              {t('settings.newPassword')}
            </label>
            <input
              id="new-password"
              type="password"
              className="form-input"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={t('settings.keepCurrentHint')}
              disabled={loading}
              autoComplete="new-password"
              name="new-password"
            />
          </div>
          <div className="settings-footer security-footer">
            <button type="submit" className="btn btn-primary" disabled={loading}>
              {loading ? t('settings.updating') : t('settings.updateCredentials')}
            </button>
          </div>
        </form>
      </details>

      <ThemeEditorModal
        open={themeEditorOpen}
        initialTheme={editingTheme}
        onClose={() => setThemeEditorOpen(false)}
        onSave={(savedTheme) => {
          const persisted = themeCtx.saveCustomTheme(savedTheme);
          patchSettings({ ui: { ...systemSettings.ui, theme: persisted.id } });
          showToast(t('theme.savedToast', { name: persisted.name }), 'success');
        }}
        onToast={showToast}
      />
    </div>
  );
}
