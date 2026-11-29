import type { AudioExport, ExportSettings, SubtitleExport, VideoExport } from '../models';

export const pollMs = 5000;
export const presetStorageKey = 'video-converter-presets-v1';

export type LocalPreset = {
  id: string;
  name: string;
  description: string;
  settings: ExportSettings;
  createdAt: string;
  updatedAt: string;
};

export const videoOptions: VideoExport[] = ['mp4', 'mkv', 'webm'];
export const audioOptions: Record<VideoExport, AudioExport[]> = {
  mp4: ['copy', 'aac', 'mp3', 'opus'],
  mkv: ['copy', 'aac', 'mp3', 'opus'],
  webm: ['copy', 'opus'],
};
export const subtitleOptions: SubtitleExport[] = ['none', 'embedded', 'separate_srt'];

export const defaultSettings: ExportSettings = {
  profile: 'h264_mp4',
  video_export: 'mp4',
  copy_video: false,
  audio_export: 'copy',
  subtitle_export: 'none',
  subtitle_language: '',
  quality_crf: null,
  target_video_bitrate: '',
  audio_bitrate_kbps: null,
  resolution: 'original',
  encoder_preset: 'veryfast',
  hardware_acceleration: 'auto',
  max_attempts: 3,
  priority: 0,
  audio_stream_indexes: null,
  subtitle_stream_indexes: null,
  audio_channel_mode: 'preserve',
  skip_existing_output: false,
};

export function loadStoredPresets(): LocalPreset[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(presetStorageKey) || '[]') as LocalPreset[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((preset) => preset && typeof preset === 'object')
      .map((preset) => {
        const settings = { ...defaultSettings, ...(preset.settings ?? {}) };
        if (settings.video_export === 'webm') settings.copy_video = false;
        if (settings.copy_video) {
          settings.quality_crf = null;
          settings.target_video_bitrate = '';
          settings.resolution = 'original';
        }
        return {
          ...preset,
          description: preset.description ?? '',
          settings,
        };
      });
  } catch {
    return [];
  }
}
