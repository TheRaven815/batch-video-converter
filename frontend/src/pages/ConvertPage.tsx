import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  CheckSquare,
  Download,
  FileVideo,
  Folder,
  FolderCog,
  Play,
  Search,
  Square,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';
import { useLocation } from 'wouter';

import { downloadOutput, fixMp4, probeSubtitles, uploadMedia } from '../api';
import { FolderConvertModal } from '../components/FolderConvertModal';
import { SelectField } from '../components/ui';
import { useAppContext } from '../context/AppContext';
import { serverKeys } from '../hooks/useServerState';
import { useI18n } from '../i18n';
import type {
  ExportProfile,
  ExportSettings,
  MediaScanFileDto,
  Mp4FixRequest,
  Mp4FixResponse,
  StagedServerFile,
} from '../models';
import { audioOptions } from '../utils/constants';
import { deriveProfile, runWithConcurrency, uniqueLanguages } from '../utils/helpers';

export default function ConvertPage() {
  const app = useAppContext();
  const { t } = useI18n();
  const [, navigate] = useLocation();
  const selectedRoot = app.roots.find((root) => root.key === app.selectedRootKey);
  const fileEntries = useMemo(
    () => app.entries.filter((entry) => entry.type === 'file'),
    [app.entries],
  );
  const selectedEntries = useMemo(
    () => fileEntries.filter((entry) => app.selectedPaths.has(entry.rel_path)),
    [app.selectedPaths, fileEntries],
  );
  const subtitleLanguages = useMemo(() => uniqueLanguages(app.staged), [app.staged]);
  const selectedStageCount = app.staged.filter((item) => item.selected).length;
  const audioCompatible = audioOptions[app.settings.video_export].includes(
    app.settings.audio_export,
  );

  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const uploadController = useRef<AbortController | null>(null);

  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [folderModalPath, setFolderModalPath] = useState('');

  const probeStagedSubtitles = useCallback(
    (items: StagedServerFile[]) => {
      const serverItems = items.filter((item) => !item.uploaded && item.rootKey);
      if (!serverItems.length) return;
      // Limit concurrent ffprobe calls so folder batches never flood the server.
      void runWithConcurrency(serverItems, 3, async (item) => {
        try {
          const result = await probeSubtitles(item.rootKey, item.sourcePath);
          const languages = [
            ...new Set(
              result.tracks
                .map((track) => track.language)
                .filter((language) => language && language !== 'und'),
            ),
          ];
          app.setStaged((current) =>
            current.map((staged) =>
              staged.id === item.id
                ? {
                    ...staged,
                    subtitleLanguages: languages,
                    subtitleTrackCount: result.tracks.length,
                    subtitleProbeStatus: 'done',
                  }
                : staged,
            ),
          );
        } catch {
          app.setStaged((current) =>
            current.map((staged) =>
              staged.id === item.id ? { ...staged, subtitleProbeStatus: 'error' } : staged,
            ),
          );
        }
      });
    },
    [app],
  );

  const uploadFiles = async (files: FileList | File[]) => {
    const pending = Array.from(files);
    if (!pending.length) return;

    const controller = new AbortController();
    uploadController.current = controller;
    setUploading(true);
    setUploadProgress(0);
    try {
      for (const [index, file] of pending.entries()) {
        const uploaded = await uploadMedia(file, {
          signal: controller.signal,
          onProgress: (percent) =>
            setUploadProgress(Math.round(((index + percent / 100) / pending.length) * 100)),
        });
        app.setStaged((current) => [
          ...current,
          {
            id: `upload:${uploaded.input_filename}`,
            rootKey: '',
            rootLabel: t('convert.uploadRoot'),
            sourcePath: uploaded.input_filename,
            name: uploaded.input_filename,
            selected: true,
            uploaded: true,
          },
        ]);
      }
      app.showToast(t('convert.uploadAdded'), 'success');
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        app.showToast(t('convert.uploadCancelled'), 'info');
      } else {
        app.showToast(error instanceof Error ? error.message : t('convert.uploadFailed'), 'error');
      }
    } finally {
      uploadController.current = null;
      setUploading(false);
      setUploadProgress(0);
    }
  };

  const addSelected = () => {
    const nextItems: StagedServerFile[] = selectedEntries.map((entry) => ({
      id: `${app.selectedRootKey}:${entry.rel_path}`,
      rootKey: app.selectedRootKey,
      rootLabel: selectedRoot?.label ?? '',
      sourcePath: entry.rel_path,
      name: entry.name,
      selected: true,
      subtitleProbeStatus: 'loading',
    }));
    app.setStaged((current) => {
      const existing = new Set(current.map((item) => item.id));
      return [...current, ...nextItems.filter((item) => !existing.has(item.id))];
    });
    probeStagedSubtitles(nextItems);
    app.setSelectedPaths(new Set());
    app.showToast(t('convert.addedToStaging'), 'success');
  };

  const mapScanFilesToStaged = (files: MediaScanFileDto[]): StagedServerFile[] =>
    files.map((file) => ({
      id: `${app.selectedRootKey}:${file.rel_path}`,
      rootKey: app.selectedRootKey,
      rootLabel: selectedRoot?.label ?? '',
      sourcePath: file.rel_path,
      name: file.name,
      selected: true,
      subtitleProbeStatus: 'loading',
    }));

  const handleFolderAddToStaging = (files: MediaScanFileDto[], ignoredCount: number) => {
    const nextItems = mapScanFilesToStaged(files);
    app.setStaged((current) => {
      const existing = new Set(current.map((item) => item.id));
      return [...current, ...nextItems.filter((item) => !existing.has(item.id))];
    });
    // Probe subtitles for the first 25 files automatically to keep server load gentle.
    probeStagedSubtitles(nextItems.slice(0, 25));
    app.showToast(
      t('folderConvert.addedCount', { count: nextItems.length, ignored: ignoredCount }),
      'success',
    );
  };

  const handleFolderConvertNow = async (files: MediaScanFileDto[]) => {
    const batchItems = mapScanFilesToStaged(files);
    await app.submitFilesBatch(batchItems);
  };

  const openFolderConvert = (path: string) => {
    setFolderModalPath(path);
    setFolderModalOpen(true);
  };

  const allVisibleFilesSelected =
    fileEntries.length > 0 && fileEntries.every((entry) => app.selectedPaths.has(entry.rel_path));

  const toggleAllVisibleFiles = () => {
    if (allVisibleFilesSelected) {
      app.setSelectedPaths(new Set());
    } else {
      app.setSelectedPaths(new Set(fileEntries.map((entry) => entry.rel_path)));
    }
  };

  const activeProfile: ExportProfile = deriveProfile(
    app.settings.video_export,
    app.settings.profile,
  );
  const currentCodec =
    app.settings.video_export === 'webm' ? 'vp9' : activeProfile === 'h265_mp4' ? 'h265' : 'h264';

  const setVideoCodec = (codec: string) => {
    app.setSettings((current) => {
      if (current.video_export === 'webm') {
        return { ...current, profile: 'vp9_webm' };
      }
      const nextProfile: ExportProfile =
        codec === 'h265' ? 'h265_mp4' : current.video_export === 'mkv' ? 'h264_mkv' : 'h264_mp4';
      return { ...current, profile: nextProfile };
    });
  };

  return (
    <div className="form-container convert-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">{t('convert.title')}</h1>
          <p className="page-subtitle">{t('convert.subtitle')}</p>
        </div>
        {app.selectedRootKey && (
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => openFolderConvert(app.currentPath)}
          >
            <FolderCog size={15} />
            <span>{t('convert.convertThisFolder')}</span>
          </button>
        )}
      </div>

      <div className="form-panel">
        <div className="section-heading-row border-b pb-2">
          <span className="form-section-title">{t('convert.sourceBrowser')}</span>
          {app.selectedRootKey && (
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => openFolderConvert(app.currentPath)}
            >
              <FolderCog size={13} />
              <span>{t('convert.convertFolder')}</span>
            </button>
          )}
        </div>

        <label
          className="upload-dropzone"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            void uploadFiles(event.dataTransfer.files);
          }}
        >
          <Upload size={18} />
          <span>{uploading ? t('convert.uploading') : t('convert.upload')}</span>
          <input
            type="file"
            accept="video/*,.mkv,.m4v"
            multiple
            hidden
            disabled={uploading}
            onChange={(event) => event.target.files && void uploadFiles(event.target.files)}
          />
        </label>

        {uploading && (
          <div className="upload-progress" role="status" aria-live="polite">
            <div className="upload-progress-row">
              <span>
                {t('convert.uploading')} {uploadProgress}%
              </span>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => uploadController.current?.abort()}
              >
                {t('common.cancel')}
              </button>
            </div>
            <div className="progress-track">
              <div className="progress-fill running" style={{ width: `${uploadProgress}%` }} />
            </div>
          </div>
        )}

        <div className="browser-controls">
          <select
            className="form-input root-select"
            value={app.selectedRootKey}
            onChange={(event) => app.setSelectedRootKey(event.target.value)}
            aria-label={t('convert.mediaRoot')}
          >
            {app.roots.length ? (
              app.roots.map((root) => (
                <option key={root.key} value={root.key}>
                  {root.label}
                </option>
              ))
            ) : (
              <option value="">{t('convert.noRoots')}</option>
            )}
          </select>
          <div className="input-wrapper">
            <input
              className="form-input has-icon"
              placeholder={t('convert.searchFiles')}
              value={app.browserQuery}
              onChange={(event) => app.setBrowserQuery(event.target.value)}
              onKeyDown={(event) =>
                event.key === 'Enter' && void app.openPath(app.currentPath, app.browserQuery)
              }
            />
            <Search size={14} className="input-icon" />
          </div>
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => void app.openPath(app.currentPath, app.browserQuery)}
          >
            {t('convert.find')}
          </button>
        </div>

        <div className="path-bar" aria-label={t('convert.currentFolder')}>
          <button type="button" className="path-btn" onClick={() => void app.openPath('', '')}>
            {t('convert.root')}
          </button>
          {app.currentPath
            .split('/')
            .filter(Boolean)
            .map((segment, index, segments) => {
              const target = segments.slice(0, index + 1).join('/');
              return (
                <Fragment key={target}>
                  <span className="path-sep">/</span>
                  {index === segments.length - 1 ? (
                    <span className="path-current">{segment}</span>
                  ) : (
                    <button
                      type="button"
                      className="path-btn"
                      onClick={() => void app.openPath(target, '')}
                    >
                      {segment}
                    </button>
                  )}
                </Fragment>
              );
            })}
        </div>

        <div className="browser-list max-h-64 overflow-y-auto">
          {app.browserLoading ? (
            <div className="skeleton-stack p-4">
              <div className="skeleton-row" />
              <div className="skeleton-row" />
              <div className="skeleton-row" />
            </div>
          ) : app.entries.length ? (
            app.entries.map((entry) => {
              const selected = app.selectedPaths.has(entry.rel_path);
              const isParentDir = entry.type === 'dir' && entry.name === '..';
              const activate = () => {
                if (entry.type === 'dir') {
                  void app.openPath(entry.rel_path, '');
                  return;
                }
                app.setSelectedPaths((current) => {
                  const next = new Set(current);
                  if (next.has(entry.rel_path)) next.delete(entry.rel_path);
                  else next.add(entry.rel_path);
                  return next;
                });
              };
              return (
                <div
                  key={`${entry.type}:${entry.rel_path}:${entry.name}`}
                  role="button"
                  tabIndex={0}
                  className={`browser-row ${selected ? 'selected' : ''}`}
                  onClick={activate}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      activate();
                    }
                  }}
                >
                  {entry.type === 'dir' ? (
                    <Folder size={16} className="text-info shrink-0" />
                  ) : (
                    <FileVideo size={16} className="text-muted shrink-0" />
                  )}
                  <span className="browser-row-name truncate">{entry.name}</span>
                  {entry.type === 'dir' && !isParentDir && (
                    <button
                      type="button"
                      className="btn btn-outline btn-xs folder-row-action"
                      onClick={(event) => {
                        event.stopPropagation();
                        openFolderConvert(entry.rel_path);
                      }}
                      title={t('convert.convertFolder')}
                    >
                      <FolderCog size={12} />
                      <span>{t('convert.convertFolder')}</span>
                    </button>
                  )}
                  {entry.type === 'file' && (
                    <input
                      type="checkbox"
                      className="form-checkbox"
                      checked={selected}
                      tabIndex={-1}
                      readOnly
                      aria-hidden="true"
                    />
                  )}
                </div>
              );
            })
          ) : (
            <div className="p-4 text-center text-muted text-xs">{t('convert.noMedia')}</div>
          )}
        </div>

        <div className="browser-footer-actions">
          <div>
            {fileEntries.length > 0 && (
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={toggleAllVisibleFiles}
              >
                {allVisibleFilesSelected ? <Square size={13} /> : <CheckSquare size={13} />}
                <span>
                  {allVisibleFilesSelected
                    ? t('convert.clearSelection')
                    : t('convert.selectAllVisible', { count: fileEntries.length })}
                </span>
              </button>
            )}
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={addSelected}
            disabled={!selectedEntries.length}
          >
            {t('convert.addSelected')}
            {selectedEntries.length > 0 ? ` (${selectedEntries.length})` : ''}
          </button>
        </div>

        {app.staged.length > 0 && (
          <div className="staged-block">
            <div className="section-heading-row border-b pb-2">
              <span className="form-section-title">
                {t('convert.stagedFiles', { count: app.staged.length })}
              </span>
              <button
                type="button"
                className="btn btn-outline btn-xs"
                onClick={() => app.setStaged([])}
              >
                {t('convert.clearStaged')}
              </button>
            </div>
            <div className="browser-list max-h-40 overflow-y-auto">
              {app.staged.map((item) => (
                <div key={item.id} className="staged-row">
                  <input
                    type="checkbox"
                    className="form-checkbox"
                    checked={item.selected}
                    onChange={(event) =>
                      app.setStaged((current) =>
                        current.map((staged) =>
                          staged.id === item.id
                            ? { ...staged, selected: event.target.checked }
                            : staged,
                        ),
                      )
                    }
                  />
                  <div className="staged-row-info">
                    <span className="browser-row-name truncate" title={item.sourcePath}>
                      {item.name}
                    </span>
                    <span className="staged-row-meta truncate">
                      {item.rootLabel}
                      {item.sourcePath && item.sourcePath !== item.name
                        ? ` · ${item.sourcePath}`
                        : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={() =>
                      app.setStaged((current) => current.filter((staged) => staged.id !== item.id))
                    }
                    aria-label={t('convert.removeStaged', { name: item.name })}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <span className="form-section-title border-b pb-2 mt-2">{t('convert.exportOptions')}</span>

        <div className="convert-toggles-grid">
          <label className="form-toggle-row settings-toggle-row" htmlFor="copy-video">
            <span className="form-toggle-info">
              <p>{t('convert.copyVideo')}</p>
              <p>{t('convert.copyVideoHelp')}</p>
            </span>
            <input
              id="copy-video"
              type="checkbox"
              className="form-checkbox"
              checked={app.settings.copy_video}
              disabled={app.settings.video_export === 'webm'}
              onChange={(event) =>
                app.setSettings((current) => ({
                  ...current,
                  copy_video: event.target.checked,
                  ...(event.target.checked
                    ? { quality_crf: null, target_video_bitrate: '', resolution: 'original' }
                    : {}),
                }))
              }
            />
          </label>

          <label className="form-toggle-row settings-toggle-row" htmlFor="skip-existing">
            <span className="form-toggle-info">
              <p>{t('convert.skipExisting')}</p>
              <p>{t('convert.skipExistingHelp')}</p>
            </span>
            <input
              id="skip-existing"
              type="checkbox"
              className="form-checkbox"
              checked={Boolean(app.settings.skip_existing_output)}
              onChange={(event) =>
                app.setSettings((current) => ({
                  ...current,
                  skip_existing_output: event.target.checked,
                }))
              }
            />
          </label>
        </div>

        <div className="form-grid">
          <SelectField
            label={t('convert.videoFormat')}
            value={app.settings.video_export}
            onChange={(value) =>
              app.setSettings((current) => {
                const video_export = value as ExportSettings['video_export'];
                return {
                  ...current,
                  video_export,
                  profile: deriveProfile(video_export, current.profile),
                  ...(video_export === 'webm' ? { copy_video: false } : {}),
                };
              })
            }
            options={[
              ['mp4', 'MP4'],
              ['mkv', 'MKV'],
              ['webm', 'WebM'],
            ]}
          />
          <SelectField
            label={t('convert.videoCodec')}
            value={currentCodec}
            disabled={app.settings.copy_video || app.settings.video_export === 'webm'}
            onChange={setVideoCodec}
            options={
              app.settings.video_export === 'webm'
                ? [['vp9', t('convert.codecVp9')]]
                : [
                    ['h264', t('convert.codecH264')],
                    ['h265', t('convert.codecH265')],
                  ]
            }
          />
          <SelectField
            label={t('convert.audio')}
            value={app.settings.audio_export}
            onChange={(value) =>
              app.setSettings((current) => ({
                ...current,
                audio_export: value as ExportSettings['audio_export'],
              }))
            }
            options={audioOptions[app.settings.video_export].map((option) => [
              option,
              option === 'copy' ? t('convert.copyOriginal') : option.toUpperCase(),
            ])}
          />
          <SelectField
            label={t('convert.subtitles')}
            value={app.settings.subtitle_export}
            onChange={(value) =>
              app.setSettings((current) => ({
                ...current,
                subtitle_export: value as ExportSettings['subtitle_export'],
              }))
            }
            options={[
              ['none', t('common.none')],
              ['embedded', t('convert.embedded')],
              ['separate_srt', t('convert.separateSrt')],
            ]}
          />
          <SelectField
            label={t('convert.languagePreference')}
            value={app.settings.subtitle_language}
            onChange={(value) =>
              app.setSettings((current) => ({ ...current, subtitle_language: value }))
            }
            options={[
              ['', t('convert.autoDetect')],
              ...subtitleLanguages.map((language) => [language, language] as [string, string]),
            ]}
          />
          <SelectField
            label={t('convert.resolution')}
            value={app.settings.resolution}
            disabled={app.settings.copy_video}
            onChange={(value) =>
              app.setSettings((current) => ({
                ...current,
                resolution: value as ExportSettings['resolution'],
              }))
            }
            options={[
              ['original', t('convert.original')],
              ['1080p', '1080p'],
              ['720p', '720p'],
              ['480p', '480p'],
            ]}
          />
          <SelectField
            label={t('convert.encoderPreset')}
            value={app.settings.encoder_preset}
            disabled={app.settings.copy_video}
            onChange={(value) =>
              app.setSettings((current) => ({
                ...current,
                encoder_preset: value as ExportSettings['encoder_preset'],
              }))
            }
            options={[
              ['ultrafast', t('convert.ultraFast')],
              ['veryfast', t('convert.veryFast')],
              ['fast', t('convert.fast')],
              ['medium', t('convert.medium')],
              ['slow', t('convert.slow')],
            ]}
          />
          <div className="form-group">
            <label className="form-label" htmlFor="quality-crf">
              {t('convert.quality')}
            </label>
            <input
              id="quality-crf"
              disabled={
                app.settings.copy_video || Boolean(app.settings.target_video_bitrate.trim())
              }
              aria-describedby={
                app.settings.target_video_bitrate.trim() ? 'quality-bitrate-note' : undefined
              }
              className="form-input"
              type="number"
              min={0}
              max={51}
              value={app.settings.quality_crf ?? ''}
              placeholder="Auto"
              onChange={(event) =>
                app.setSettings((current) => ({
                  ...current,
                  quality_crf: event.target.value === '' ? null : Number(event.target.value),
                }))
              }
            />
            {app.settings.target_video_bitrate.trim() && (
              <p id="quality-bitrate-note" className="settings-help">
                {t('convert.crfIgnored')}
              </p>
            )}
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="video-bitrate">
              {t('convert.videoBitrate')}
            </label>
            <input
              id="video-bitrate"
              className="form-input"
              placeholder={t('convert.videoBitrateHint')}
              disabled={app.settings.copy_video}
              value={app.settings.target_video_bitrate}
              onChange={(event) =>
                app.setSettings((current) => ({
                  ...current,
                  target_video_bitrate: event.target.value,
                }))
              }
            />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="audio-bitrate">
              {t('convert.audioBitrate')}
            </label>
            <input
              id="audio-bitrate"
              className="form-input"
              type="number"
              min={32}
              max={512}
              value={app.settings.audio_bitrate_kbps ?? ''}
              placeholder="Auto"
              onChange={(event) =>
                app.setSettings((current) => ({
                  ...current,
                  audio_bitrate_kbps: event.target.value === '' ? null : Number(event.target.value),
                }))
              }
            />
          </div>
          <SelectField
            label={t('convert.hardwareAcceleration')}
            value={app.settings.hardware_acceleration}
            disabled={app.settings.copy_video}
            onChange={(value) =>
              app.setSettings((current) => ({
                ...current,
                hardware_acceleration: value as ExportSettings['hardware_acceleration'],
              }))
            }
            options={[
              ['auto', t('convert.autoDetect')],
              ['disabled', t('convert.disabled')],
              ['v4l2m2m', 'Raspberry Pi V4L2'],
            ]}
          />
          <div className="form-group">
            <label className="form-label" htmlFor="retry-attempts">
              {t('convert.retryAttempts')}
            </label>
            <input
              id="retry-attempts"
              className="form-input"
              type="number"
              min={1}
              max={10}
              value={app.settings.max_attempts}
              onChange={(event) =>
                app.setSettings((current) => ({
                  ...current,
                  max_attempts: Number(event.target.value),
                }))
              }
            />
          </div>
          <SelectField
            label={t('convert.queuePriority')}
            value={String(app.settings.priority)}
            onChange={(value) =>
              app.setSettings((current) => ({ ...current, priority: Number(value) }))
            }
            options={[
              ['0', t('convert.normal')],
              ['5', t('convert.high')],
              ['10', t('convert.urgent')],
              ['-5', t('convert.low')],
            ]}
          />
        </div>

        {!audioCompatible && (
          <p className="form-alert-error" role="alert">
            {t('convert.incompatibleAudio')}
          </p>
        )}

        <div className="convert-actions border-t pt-4 flex items-center justify-end gap-2">
          <button type="button" className="btn btn-outline" onClick={() => navigate('/dashboard')}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void app.submitBatch()}
            disabled={app.submitting || selectedStageCount === 0 || !audioCompatible}
          >
            <Play size={14} />
            <span>
              {app.submitting
                ? t('convert.submitting')
                : t('convert.queueJobs', { count: selectedStageCount })}
            </span>
          </button>
        </div>
      </div>

      {/* Sibling utility card (never nested inside the main form-panel) */}
      <Mp4RepairCard />

      <FolderConvertModal
        open={folderModalOpen}
        rootKey={app.selectedRootKey}
        rootLabel={selectedRoot?.label ?? ''}
        folderPath={folderModalPath}
        submitting={app.submitting}
        audioCompatible={audioCompatible}
        onClose={() => setFolderModalOpen(false)}
        onAddToStaging={handleFolderAddToStaging}
        onConvertNow={handleFolderConvertNow}
      />
    </div>
  );
}

function Mp4RepairCard() {
  const app = useAppContext();
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [fixing, setFixing] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [repaired, setRepaired] = useState<Mp4FixResponse | null>(null);
  const [downloading, setDownloading] = useState(false);
  const repairController = useRef<AbortController | null>(null);
  useEffect(() => () => repairController.current?.abort(), []);

  const stagedOptions = app.staged.filter((s) => s.name.toLowerCase().endsWith('.mp4'));
  const canUseBrowser = app.selectedPaths.size > 0;

  const handleRepair = async () => {
    let payload: Mp4FixRequest | null = null;
    if (selected && stagedOptions.find((s) => s.id === selected)) {
      const item = stagedOptions.find((s) => s.id === selected)!;
      if (item.uploaded) {
        payload = { input_filename: item.sourcePath };
      } else {
        payload = { source_root_key: item.rootKey, source_path: item.sourcePath };
      }
    } else if (canUseBrowser) {
      const first = Array.from(app.selectedPaths)[0];
      if (first && first.toLowerCase().endsWith('.mp4')) {
        payload = { source_root_key: app.selectedRootKey, source_path: first };
      }
    }
    if (!payload) {
      app.showToast(t('mp4Fix.selectFirst'), 'error');
      return;
    }
    setFixing(true);
    setRepaired(null);
    const controller = new AbortController();
    repairController.current = controller;
    try {
      const res = await fixMp4(payload, controller.signal);
      setRepaired(res);
      void queryClient.invalidateQueries({ queryKey: serverKeys.outputs });
      app.showToast(res.message, 'success');
    } catch (error) {
      if (controller.signal.aborted) {
        app.showToast(t('mp4Fix.cancelled'), 'info');
      } else {
        app.showToast(error instanceof Error ? error.message : t('mp4Fix.failed'), 'error');
      }
    } finally {
      repairController.current = null;
      setFixing(false);
    }
  };

  return (
    <details className="settings-security-panel">
      <summary className="settings-summary">
        <span className="flex items-center gap-2">
          <Wrench size={15} className="text-muted" />
          <span>
            <span className="form-section-title">{t('mp4Fix.title')}</span>
            <small className="settings-help">{t('mp4Fix.description')}</small>
          </span>
        </span>
        <span className="settings-chevron">▼</span>
      </summary>
      <div className="repair-panel-body">
        {stagedOptions.length > 0 && (
          <div className="form-group">
            <label className="form-label" htmlFor="mp4-repair-source">
              {t('mp4Fix.selectLabel')}
            </label>
            <select
              id="mp4-repair-source"
              className="form-input"
              value={selected ?? ''}
              onChange={(e) => setSelected(e.target.value || null)}
              disabled={fixing}
            >
              <option value="">{t('mp4Fix.selectPlaceholder')}</option>
              {stagedOptions.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} [{item.rootLabel}]
                </option>
              ))}
            </select>
          </div>
        )}
        {(repaired || fixing) && (
          <p role="status" className="text-xs text-secondary break-anywhere">
            {repaired
              ? t('mp4Fix.repairedCopy', { name: repaired.filename })
              : t('mp4Fix.creating')}
          </p>
        )}
        <div className="flex items-center justify-end gap-2">
          {repaired && (
            <button
              type="button"
              className="btn btn-outline"
              disabled={downloading}
              onClick={() => {
                setDownloading(true);
                void downloadOutput(repaired.filename)
                  .catch((error: unknown) =>
                    app.showToast(
                      error instanceof Error ? error.message : t('mp4Fix.downloadFailed'),
                      'error',
                    ),
                  )
                  .finally(() => setDownloading(false));
              }}
            >
              <Download size={14} aria-hidden="true" />
              <span>{downloading ? t('mp4Fix.downloading') : t('mp4Fix.download')}</span>
            </button>
          )}
          {fixing && (
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => repairController.current?.abort()}
            >
              {t('mp4Fix.cancel')}
            </button>
          )}
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => void handleRepair()}
            disabled={fixing}
          >
            <Wrench size={14} />
            <span>{fixing ? t('mp4Fix.creating') : t('mp4Fix.create')}</span>
          </button>
        </div>
      </div>
    </details>
  );
}
