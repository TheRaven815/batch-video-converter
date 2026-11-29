import { useId } from 'react';
import { Sliders, Trash2 } from 'lucide-react';
import { useLocation } from 'wouter';

import { SelectField } from '../components/ui';
import { useAppContext } from '../context/AppContext';
import { useI18n } from '../i18n';
import type { ExportProfile, ExportSettings } from '../models';
import { audioOptions, defaultSettings } from '../utils/constants';
import { deriveProfile } from '../utils/helpers';

export default function PresetsPage() {
  const app = useAppContext();
  const { t } = useI18n();
  const [, navigate] = useLocation();
  const audioCompatible = audioOptions[app.presetSettings.video_export].includes(
    app.presetSettings.audio_export,
  );

  const activeProfile: ExportProfile = deriveProfile(
    app.presetSettings.video_export,
    app.presetSettings.profile,
  );
  const currentCodec =
    app.presetSettings.video_export === 'webm'
      ? 'vp9'
      : activeProfile === 'h265_mp4'
        ? 'h265'
        : 'h264';

  const choices = {
    video_export: [
      ['mp4', 'MP4'],
      ['mkv', 'MKV'],
      ['webm', 'WebM'],
    ],
    audio_export: audioOptions[app.presetSettings.video_export].map(
      (option) =>
        [option, option === 'copy' ? t('convert.copyOriginal') : option.toUpperCase()] as const,
    ),
    subtitle_export: [
      ['none', t('common.none')],
      ['embedded', t('convert.embedded')],
      ['separate_srt', t('convert.separateSrt')],
    ],
  } as const;

  return (
    <div className="form-container presets-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">{t('presets.title')}</h1>
          <p className="page-subtitle">{t('presets.subtitle')}</p>
        </div>
      </div>

      <div className="form-panel">
        <span className="form-section-title border-b pb-2">
          {app.editingPresetId ? t('presets.edit') : t('presets.create')}
        </span>
        <div className="form-grid preset-identity-grid">
          <TextField
            label={t('presets.name')}
            value={app.presetName}
            placeholder={t('presets.namePlaceholder')}
            onChange={app.setPresetName}
          />
          <TextField
            label={t('presets.description')}
            value={app.presetDescription}
            placeholder={t('presets.descriptionPlaceholder')}
            onChange={app.setPresetDescription}
          />
        </div>

        <span className="form-section-title border-b pb-2 mt-2">{t('presets.exportOptions')}</span>
        <label className="form-toggle-row settings-toggle-row" htmlFor="preset-copy-video">
          <span className="form-toggle-info">
            <p>{t('convert.copyVideo')}</p>
            <p>{t('convert.copyVideoHelp')}</p>
          </span>
          <input
            id="preset-copy-video"
            type="checkbox"
            className="form-checkbox"
            checked={app.presetSettings.copy_video}
            disabled={app.presetSettings.video_export === 'webm'}
            onChange={(event) =>
              app.setPresetSettings((current) => ({
                ...current,
                copy_video: event.target.checked,
                ...(event.target.checked
                  ? { quality_crf: null, target_video_bitrate: '', resolution: 'original' }
                  : {}),
              }))
            }
          />
        </label>

        <div className="form-grid preset-options-grid">
          <SelectField
            label={t('convert.videoFormat')}
            value={app.presetSettings.video_export}
            options={choices.video_export}
            onChange={(value) =>
              app.setPresetSettings((current) => {
                const video_export = value as ExportSettings['video_export'];
                return {
                  ...current,
                  video_export,
                  profile: deriveProfile(video_export, current.profile),
                  ...(video_export === 'webm' ? { copy_video: false } : {}),
                };
              })
            }
          />
          <SelectField
            label={t('convert.videoCodec')}
            value={currentCodec}
            disabled={app.presetSettings.copy_video || app.presetSettings.video_export === 'webm'}
            options={
              app.presetSettings.video_export === 'webm'
                ? [['vp9', t('convert.codecVp9')]]
                : [
                    ['h264', t('convert.codecH264')],
                    ['h265', t('convert.codecH265')],
                  ]
            }
            onChange={(codec) =>
              app.setPresetSettings((current) => {
                if (current.video_export === 'webm') return { ...current, profile: 'vp9_webm' };
                const profile: ExportProfile =
                  codec === 'h265'
                    ? 'h265_mp4'
                    : current.video_export === 'mkv'
                      ? 'h264_mkv'
                      : 'h264_mp4';
                return { ...current, profile };
              })
            }
          />
          <SelectField
            label={t('convert.audio')}
            value={app.presetSettings.audio_export}
            options={choices.audio_export}
            onChange={(value) =>
              app.setPresetSettings((current) => ({
                ...current,
                audio_export: value as ExportSettings['audio_export'],
              }))
            }
          />
          <SelectField
            label={t('convert.subtitles')}
            value={app.presetSettings.subtitle_export}
            options={choices.subtitle_export}
            onChange={(value) =>
              app.setPresetSettings((current) => ({
                ...current,
                subtitle_export: value as ExportSettings['subtitle_export'],
              }))
            }
          />
          <TextField
            label={t('convert.languagePreference')}
            value={app.presetSettings.subtitle_language}
            onChange={(subtitle_language) =>
              app.setPresetSettings((current) => ({ ...current, subtitle_language }))
            }
          />
          <SelectField
            label={t('convert.resolution')}
            value={app.presetSettings.resolution}
            disabled={app.presetSettings.copy_video}
            options={[
              ['original', t('convert.original')],
              ['1080p', '1080p'],
              ['720p', '720p'],
              ['480p', '480p'],
            ]}
            onChange={(value) =>
              app.setPresetSettings((current) => ({
                ...current,
                resolution: value as ExportSettings['resolution'],
              }))
            }
          />
          <SelectField
            label={t('convert.encoderPreset')}
            value={app.presetSettings.encoder_preset}
            disabled={app.presetSettings.copy_video}
            options={[
              ['ultrafast', t('convert.ultraFast')],
              ['veryfast', t('convert.veryFast')],
              ['fast', t('convert.fast')],
              ['medium', t('convert.medium')],
              ['slow', t('convert.slow')],
            ]}
            onChange={(value) =>
              app.setPresetSettings((current) => ({
                ...current,
                encoder_preset: value as ExportSettings['encoder_preset'],
              }))
            }
          />
          <SelectField
            label={t('convert.hardwareAcceleration')}
            value={app.presetSettings.hardware_acceleration}
            disabled={app.presetSettings.copy_video}
            options={[
              ['auto', t('convert.autoDetect')],
              ['disabled', t('convert.disabled')],
              ['v4l2m2m', 'V4L2 M2M'],
            ]}
            onChange={(value) =>
              app.setPresetSettings((current) => ({
                ...current,
                hardware_acceleration: value as ExportSettings['hardware_acceleration'],
              }))
            }
          />
          <NumberField
            label={t('convert.quality')}
            value={app.presetSettings.quality_crf}
            min={0}
            max={51}
            placeholder="Auto"
            disabled={app.presetSettings.copy_video}
            onChange={(quality_crf) =>
              app.setPresetSettings((current) => ({ ...current, quality_crf }))
            }
          />
          <TextField
            label={t('convert.videoBitrate')}
            value={app.presetSettings.target_video_bitrate}
            disabled={app.presetSettings.copy_video}
            onChange={(target_video_bitrate) =>
              app.setPresetSettings((current) => ({ ...current, target_video_bitrate }))
            }
          />
          <NumberField
            label={t('convert.audioBitrate')}
            value={app.presetSettings.audio_bitrate_kbps}
            min={32}
            max={512}
            placeholder="Auto"
            onChange={(audio_bitrate_kbps) =>
              app.setPresetSettings((current) => ({ ...current, audio_bitrate_kbps }))
            }
          />
        </div>

        {!audioCompatible && (
          <p className="form-alert-error" role="alert">
            {t('convert.incompatibleAudio')}
          </p>
        )}

        <div className="pt-4 border-t flex gap-2 justify-end">
          <button type="button" className="btn btn-outline" onClick={app.resetPresetForm}>
            {t('presets.clearForm')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!app.presetName.trim() || !audioCompatible}
            onClick={() => {
              app.savePreset();
              app.showToast(
                app.editingPresetId ? t('presets.updated') : t('presets.saved'),
                'success',
              );
            }}
          >
            {app.editingPresetId ? t('presets.update') : t('presets.save')}
          </button>
        </div>
      </div>

      <div className="presets-grid">
        {app.presets.map((preset) => {
          const codecLabel = preset.settings.copy_video
            ? 'REMUX'
            : preset.settings.video_export === 'webm'
              ? 'VP9'
              : preset.settings.profile === 'h265_mp4'
                ? 'H.265'
                : 'H.264';
          return (
            <div className="preset-card" key={preset.id}>
              <div className="preset-header">
                <span className="preset-badge">
                  {preset.settings.video_export.toUpperCase()} · {codecLabel}
                </span>
                <span className="preset-type">{t('presets.custom')}</span>
              </div>
              <div className="preset-body">
                <h4>{preset.name}</h4>
                <p>{preset.description || t('presets.noDescription')}</p>
                <div className="preset-chips">
                  <span>{preset.settings.audio_export.toUpperCase()}</span>
                  <span>{preset.settings.resolution}</span>
                  {preset.settings.quality_crf !== null && (
                    <span>CRF {preset.settings.quality_crf}</span>
                  )}
                </div>
              </div>
              <div className="mt-auto pt-4 flex gap-2 border-t">
                <button
                  type="button"
                  className="btn btn-primary flex-grow justify-center"
                  onClick={() => {
                    const nextSettings = { ...defaultSettings, ...preset.settings };
                    if (nextSettings.video_export === 'webm') nextSettings.copy_video = false;
                    app.setSettings(nextSettings);
                    navigate('/convert');
                    app.showToast(t('presets.loaded', { name: preset.name }), 'info');
                  }}
                >
                  {t('presets.apply')}
                </button>
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => app.startEditPreset(preset)}
                >
                  {t('common.edit')}
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => app.deletePreset(preset.id)}
                  aria-label={t('presets.deleteNamed', { name: preset.name })}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          );
        })}
        <button type="button" className="preset-card preset-new" onClick={app.resetPresetForm}>
          <Sliders size={22} className="text-muted" />
          <div className="text-sm font-medium text-secondary mt-2">{t('presets.new')}</div>
          <div className="text-xs text-muted mt-1">{t('presets.newHelp')}</div>
        </button>
      </div>
    </div>
  );
}

function TextField({
  label,
  value,
  onChange,
  placeholder,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="form-group">
      <label className="form-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="form-input"
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

function NumberField({
  label,
  value,
  onChange,
  placeholder,
  min,
  max,
  disabled = false,
}: {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
  placeholder?: string;
  min?: number;
  max?: number;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="form-group">
      <label className="form-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="form-input"
        type="number"
        min={min}
        max={max}
        placeholder={placeholder}
        value={value ?? ''}
        disabled={disabled}
        onChange={(event) =>
          onChange(event.target.value === '' ? null : Number(event.target.value))
        }
      />
    </div>
  );
}
