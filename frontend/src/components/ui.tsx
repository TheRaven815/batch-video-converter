import React, { useEffect, useId, useRef } from 'react';
import type {
  BatchSummaryDto,
  JobStatus,
  JobRecord,
  JobFilters,
  OutputFileDto,
  WorkerHealthResponse,
} from '../models';
import { downloadJobLog, downloadOutput, getProtectedMediaUrl } from '../api';
import { statusVariant, getProgress, formatEta, formatDate, formatBytes } from '../utils/helpers';
import {
  Trash2,
  Download,
  Layers,
  Archive,
  Cpu,
  X,
  Play,
  FileText,
  Search,
  XCircle,
  AlertTriangle,
  RotateCcw,
  CheckCheck,
} from 'lucide-react';
import { useI18n, type MessageKey } from '../i18n';
import { ModalDialog } from './ModalDialog';

export function HealthPill({ label, ok, meta }: { label: string; ok: boolean; meta?: string }) {
  const { t } = useI18n();
  return (
    <div
      className="status-item"
      title={`${label}: ${ok ? t('common.status.ok') : t('common.status.error')}${meta ? ` (${meta})` : ''}`}
    >
      <span className={`status-dot ${ok ? 'ok' : 'error'} ${ok && !meta ? 'pulse' : ''}`}></span>
      <span>
        {label}
        {meta ? (
          <span>
            : <span className="font-mono text-zinc-200">{meta}</span>
          </span>
        ) : null}
      </span>
    </div>
  );
}

export function StatusBadge({ status }: { status: JobStatus }) {
  const { t } = useI18n();
  const variant = statusVariant(status);
  let icon = null;
  if (variant === 'done')
    icon = (
      <span
        style={{
          width: '4px',
          height: '4px',
          display: 'inline-block',
          borderRadius: '50%',
          backgroundColor: 'var(--emerald-400)',
        }}
      ></span>
    );
  if (variant === 'running')
    icon = (
      <span
        className="pulse"
        style={{
          width: '4px',
          height: '4px',
          display: 'inline-block',
          borderRadius: '50%',
          backgroundColor: 'var(--blue-400)',
        }}
      ></span>
    );

  return (
    <span className={`badge badge-${variant}`}>
      {icon}
      <span>{t(`status.${status}` as MessageKey)}</span>
    </span>
  );
}

export function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon">
        <Layers size={20} />
      </div>
      <div>
        <div className="text-sm font-medium text-zinc-200">{title}</div>
        {body && <div className="text-xs text-zinc-500 mt-1 max-w-xs mx-auto">{body}</div>}
      </div>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function useFocusTrap(active: boolean, containerRef: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;

    const previouslyFocused = document.activeElement as HTMLElement | null;
    const focusable = () =>
      Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (element) => element.getAttribute('aria-hidden') !== 'true',
      );

    focusable()[0]?.focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const items = focusable();
      if (!items.length) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const current = document.activeElement;
      if (event.shiftKey && (current === first || !container.contains(current))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (current === last || !container.contains(current))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previouslyFocused?.focus?.();
    };
  }, [active, containerRef]);
}

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  danger = true,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  body: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const titleId = useId();

  return (
    <ModalDialog open={open} onClose={onCancel} labelledBy={titleId} size="sm">
      <div className="modal-card">
        <h1 id={titleId} className="modal-title">
          {title}
        </h1>
        <p className="modal-body">{body}</p>
        <div className="modal-actions">
          <button type="button" className="btn btn-outline" onClick={onCancel} autoFocus>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className={danger ? 'btn btn-danger' : 'btn btn-primary'}
            onClick={onConfirm}
          >
            {confirmLabel ?? t('common.delete')}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}

function DetailItem({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="detail-item">
      <span className="detail-label">{label}</span>
      <span className={`detail-value ${mono ? 'font-mono' : ''}`}>{value ?? '—'}</span>
    </div>
  );
}

export function JobDetailDrawer({ job, onClose }: { job: JobRecord | null; onClose: () => void }) {
  const { language, t } = useI18n();
  const drawerRef = useRef<HTMLElement>(null);
  useFocusTrap(Boolean(job), drawerRef);
  useEffect(() => {
    if (!job) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    document.body.classList.add('drawer-open');
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.classList.remove('drawer-open');
    };
  }, [job, onClose]);

  if (!job) return null;

  const name = job.input_filename || job.source_path || job.id;
  const isRunning = statusVariant(job.status) === 'running';
  const timeline = Array.isArray(job.timeline) ? job.timeline : [];
  const logTail = Array.isArray(job.log_tail) ? job.log_tail : [];
  const telemetry = Array.isArray(job.telemetry_history) ? job.telemetry_history : [];

  return (
    <>
      <div className="detail-overlay" onClick={onClose}></div>
      <aside
        className="detail-drawer"
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('job.details', { name })}
      >
        <div className="detail-header">
          <div className="flex items-center gap-2" style={{ minWidth: 0 }}>
            <StatusBadge status={job.status} />
            <h3 className="detail-title truncate" title={name}>
              {name}
            </h3>
          </div>
          <button className="btn-icon" onClick={onClose} aria-label={t('job.closeDetails')}>
            <X size={16} />
          </button>
        </div>

        {job.error_message && (
          <div className="detail-section">
            <span className="detail-section-title">{t('job.error')}</span>
            <div className="form-alert-error font-mono" style={{ overflowWrap: 'anywhere' }}>
              {job.error_message}
            </div>
          </div>
        )}
        {!!job.warnings?.length && (
          <div className="detail-section">
            <span className="detail-section-title">{t('job.warnings')}</span>
            <ul className="settings-help" style={{ overflowWrap: 'anywhere' }}>
              {job.warnings.map((warning, index) => (
                <li key={index}>{warning}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="detail-section">
          <span className="detail-section-title">{t('job.overview')}</span>
          <div className="detail-grid">
            <DetailItem label={t('job.progress')} value={`${getProgress(job)}%`} mono />
            <DetailItem label={t('job.phase')} value={job.progress_phase || '—'} />
            <DetailItem label={t('job.profile')} value={job.profile} mono />
            <DetailItem
              label={t('job.target')}
              value={`${job.video_export} / ${job.audio_export} / ${job.subtitle_export}`}
              mono
            />
            {job.copy_video && <DetailItem label={t('job.videoMode')} value={t('job.copyMode')} />}
            <DetailItem label={t('job.attempts')} value={job.attempt_count} mono />
            <DetailItem
              label={t('job.batch')}
              value={job.batch_id ? job.batch_id.slice(0, 8) : '—'}
              mono
            />
            <DetailItem label={t('job.created')} value={formatDate(job.created_at, language)} />
            <DetailItem label={t('job.started')} value={formatDate(job.started_at, language)} />
            <DetailItem label={t('job.finished')} value={formatDate(job.finished_at, language)} />
            <DetailItem
              label={t('job.output')}
              value={
                job.output_filename ? (
                  job.output_location === 'source_dir' ? (
                    <span>
                      {job.output_filename} ({t('job.outputInSourceFolder')})
                    </span>
                  ) : (
                    <button
                      className="detail-link"
                      onClick={() => void downloadOutput(job.output_filename!)}
                    >
                      {job.output_filename}
                    </button>
                  )
                ) : (
                  '—'
                )
              }
              mono
            />
          </div>
        </div>

        {isRunning && (
          <div className="detail-section">
            <span className="detail-section-title">{t('job.liveTelemetry')}</span>
            <div className="detail-grid">
              <DetailItem label="FPS" value={job.progress_fps ?? '—'} mono />
              <DetailItem label={t('job.speed')} value={job.progress_speed ?? '—'} mono />
              <DetailItem label={t('job.bitrate')} value={job.progress_bitrate ?? '—'} mono />
              <DetailItem
                label={t('job.eta')}
                value={formatEta(job.progress_eta_seconds, language)}
                mono
              />
            </div>
          </div>
        )}

        {telemetry.length > 1 && (
          <div className="detail-section">
            <span className="detail-section-title">{t('job.progressHistory')}</span>
            <svg
              className="telemetry-chart"
              viewBox="0 0 300 90"
              role="img"
              aria-label={t('job.progressChart')}
            >
              <polyline
                points={telemetry
                  .map((point, index) => {
                    const x = (index / Math.max(1, telemetry.length - 1)) * 300;
                    const y = 86 - (Number(point.progress_percent ?? 0) / 100) * 82;
                    return `${x},${y}`;
                  })
                  .join(' ')}
              />
            </svg>
          </div>
        )}

        {timeline.length > 0 && (
          <div className="detail-section">
            <span className="detail-section-title">{t('job.timeline')}</span>
            <ol className="timeline-list">
              {timeline
                .slice()
                .reverse()
                .map((entry, index) => (
                  <li className="timeline-item" key={index}>
                    <span className="timeline-time">{formatDate(entry.at, language)}</span>
                    <span>
                      <span className="text-zinc-300">{entry.phase || entry.status}</span>
                      {entry.message ? (
                        <span className="text-zinc-500"> — {entry.message}</span>
                      ) : null}
                    </span>
                  </li>
                ))}
            </ol>
          </div>
        )}

        <div className="detail-section">
          <div className="detail-section-header">
            <span className="detail-section-title">
              {t('job.logTitle', { count: logTail.length })}
            </span>
            <button
              className="btn btn-outline"
              onClick={() => void downloadJobLog(job.id)}
              title={t('job.downloadLog')}
            >
              <FileText size={12} /> {t('job.fullLog')}
            </button>
          </div>
          {logTail.length ? (
            <pre className="log-box">{logTail.join('\n')}</pre>
          ) : (
            <p className="text-xs text-zinc-500" style={{ margin: 0 }}>
              {t('job.noLog')}
            </p>
          )}
        </div>
      </aside>
    </>
  );
}

export function OutputsPanel({
  outputs,
  onClear,
  onDownload,
  onDelete,
}: {
  outputs: OutputFileDto[];
  onClear?: () => void;
  onDownload?: (filename: string) => void;
  onDelete?: (filename: string) => void;
}) {
  const { language, t } = useI18n();
  return (
    <div className="sidebar-panel">
      <div className="sidebar-header">
        <span className="sidebar-title">
          <Archive size={14} className="text-zinc-400" aria-hidden="true" />
          <span>{t('outputs.title')}</span>
          <span
            className="outputs-count-pill font-mono tabular-nums"
            title={t('outputs.files', { count: outputs.length })}
            aria-label={t('outputs.files', { count: outputs.length })}
          >
            {outputs.length}
          </span>
        </span>
        {onClear && (
          <button
            type="button"
            onClick={onClear}
            disabled={outputs.length === 0}
            className="btn btn-danger btn-xs"
            title={t('outputs.clear')}
            aria-label={t('outputs.clear')}
          >
            <Trash2 size={12} aria-hidden="true" />
            <span>{t('outputs.clearAction')}</span>
          </button>
        )}
      </div>
      <div className="space-y-2 outputs-scroll pr-1">
        {outputs.length ? (
          outputs.slice(0, 20).map((output) => (
            <div className="output-item" key={output.filename}>
              <OutputThumbnail
                path={output.thumbnail_url}
                alt={t('outputs.thumbnail', { filename: output.filename })}
              />
              <div className="output-item-info">
                <p className="text-xs font-medium text-zinc-300 truncate" title={output.filename}>
                  {output.filename}
                </p>
                <span className="text-xs font-mono text-zinc-500 block mt-1">
                  {formatDate(output.modified_at, language)} • {formatBytes(output.size_bytes)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!output.preview_url) return;
                  void getProtectedMediaUrl(output.preview_url)
                    .then((url) => window.open(url, '_blank', 'noopener,noreferrer'))
                    .catch(() => undefined);
                }}
                className="output-btn"
                title={t('common.preview')}
                aria-label={t('outputs.previewNamed', { filename: output.filename })}
              >
                <Play size={12} aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onDownload?.(output.filename)}
                className="output-btn"
                title={t('common.download')}
                aria-label={t('outputs.downloadNamed', { filename: output.filename })}
              >
                <Download size={12} aria-hidden="true" />
              </button>
              {onDelete && (
                <button
                  type="button"
                  onClick={() => onDelete(output.filename)}
                  className="output-btn"
                  title={t('common.delete')}
                  aria-label={t('outputs.deleteNamed', { filename: output.filename })}
                >
                  <Trash2 size={12} aria-hidden="true" />
                </button>
              )}
            </div>
          ))
        ) : (
          <div className="text-center py-6">
            <p className="text-xs text-zinc-500">{t('outputs.empty')}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function OutputThumbnail({ path, alt }: { path?: string | null; alt: string }) {
  const [url, setUrl] = React.useState<string | null>(null);
  useEffect(() => {
    let active = true;
    if (path) {
      void getProtectedMediaUrl(path)
        .then((resolved) => {
          if (active) setUrl(resolved);
        })
        .catch(() => {
          if (active) setUrl(null);
        });
    }
    return () => {
      active = false;
    };
  }, [path]);
  return url ? <img className="output-thumbnail" src={url} alt={alt} loading="lazy" /> : null;
}

export function SystemResourcesPanel({
  workerHealth,
}: {
  workerHealth: WorkerHealthResponse | null;
}) {
  const { t } = useI18n();
  const cpuPercent = Math.round(workerHealth?.cpu_percent ?? 0);
  const diskPercent = Math.round(workerHealth?.disk_used_percent ?? 0);
  const runningJobs = workerHealth?.running_jobs ?? 0;
  const effectiveConcurrency = Math.max(1, workerHealth?.effective_worker_concurrency ?? 1);
  const activeRatio = Math.min((runningJobs / effectiveConcurrency) * 100, 100);
  const hwEncoders = workerHealth?.hardware_encoders ?? [];

  return (
    <div className="sidebar-panel">
      <div className="sidebar-header">
        <span className="sidebar-title">
          <Cpu size={14} className="text-muted" />
          <span>{t('resources.title')}</span>
        </span>
        {!workerHealth ? (
          <span className="text-xs font-mono text-muted">{t('common.offline')}</span>
        ) : cpuPercent > 85 ? (
          <span className="text-xs font-mono text-danger">{t('resources.highLoad')}</span>
        ) : cpuPercent > 50 ? (
          <span className="text-xs font-mono text-warning">{t('resources.moderate')}</span>
        ) : (
          <span className="text-xs font-mono text-success">{t('resources.stable')}</span>
        )}
      </div>

      <div className="resource-item">
        <div className="resource-label">
          <span>{t('resources.cpu')}</span>
          <span className="font-mono tabular-nums">{cpuPercent}%</span>
        </div>
        <div className="resource-track">
          <div
            className="resource-fill"
            style={{
              width: `${cpuPercent}%`,
              backgroundColor:
                cpuPercent > 85
                  ? 'var(--danger)'
                  : cpuPercent > 60
                    ? 'var(--warning)'
                    : 'var(--accent)',
            }}
          />
        </div>
      </div>

      <div className="resource-item">
        <div className="resource-label">
          <span>{t('resources.disk')}</span>
          <span className="font-mono tabular-nums">
            {t('resources.free', {
              value: formatBytes(workerHealth?.disk_free_bytes ?? 0),
            })}
          </span>
        </div>
        <div className="resource-track">
          <div
            className="resource-fill"
            style={{
              width: `${diskPercent}%`,
              backgroundColor: diskPercent > 90 ? 'var(--danger)' : 'var(--success)',
            }}
          />
        </div>
      </div>

      <div className="resource-item">
        <div className="resource-label">
          <span>{t('resources.activeJobs')}</span>
          <span className="font-mono tabular-nums">
            {runningJobs} / {effectiveConcurrency}
          </span>
        </div>
        <div className="resource-track">
          <div
            className="resource-fill"
            style={{
              width: `${activeRatio}%`,
              backgroundColor: 'var(--info)',
            }}
          />
        </div>
      </div>

      <div className="resource-kv-list">
        <div className="resource-label">
          <span>{t('resources.queueDepth')}</span>
          <span className="font-mono tabular-nums text-secondary">
            {workerHealth?.queue_depth ?? 0}
          </span>
        </div>
        <div className="resource-label">
          <span>{t('resources.workerHeartbeat')}</span>
          <span className={workerHealth?.worker_online ? 'text-success' : 'text-danger'}>
            {workerHealth?.worker_online ? t('common.online') : t('common.offline')}
          </span>
        </div>
        <div className="resource-label">
          <span>{t('resources.hwEncoders')}</span>
          <span className="font-mono text-secondary truncate">
            {hwEncoders.length ? hwEncoders.join(', ') : t('resources.hwNone')}
          </span>
        </div>
      </div>
    </div>
  );
}

export function JobControls({
  filters,
  setFilters,
  selectedCount,
  completedCount,
  setSelectedJobIds,
  runBulkAction,
  onClearCompleted,
}: {
  filters: JobFilters;
  setFilters: React.Dispatch<React.SetStateAction<JobFilters>>;
  selectedCount: number;
  completedCount: number;
  setSelectedJobIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  runBulkAction: (action: 'cancel' | 'start' | 'archive' | 'delete') => void;
  onClearCompleted: () => void;
}) {
  const { t } = useI18n();
  const statuses: JobStatus[] = ['queued', 'running', 'cancelled', 'completed', 'failed'];
  const hasActiveFilters = Boolean(
    filters.q ||
    filters.status !== 'all' ||
    filters.profile ||
    filters.sourceType !== 'all' ||
    filters.includeArchived,
  );

  return (
    <div className="panel-toolbar">
      <div className="panel-filters">
        <div className="input-wrapper">
          <input
            type="text"
            value={filters.q}
            onChange={(e) => setFilters((v) => ({ ...v, q: e.target.value }))}
            placeholder={t('job.searchPlaceholder')}
            className="form-input has-icon"
            aria-label={t('job.searchAria')}
          />
          <span className="input-icon">
            <Search size={14} aria-hidden="true" />
          </span>
        </div>

        <select
          value={filters.status}
          onChange={(e) =>
            setFilters((v) => ({ ...v, status: e.target.value as JobFilters['status'] }))
          }
          className="form-input toolbar-select"
          aria-label={t('job.filterStatus')}
        >
          <option value="all">{t('job.allStatuses')}</option>
          {statuses.map((status) => (
            <option key={status} value={status}>
              {t(`status.${status}` as MessageKey)}
            </option>
          ))}
        </select>

        <select
          value={filters.profile}
          onChange={(e) => setFilters((v) => ({ ...v, profile: e.target.value }))}
          className="form-input toolbar-select"
          aria-label={t('job.filterProfile')}
        >
          <option value="">{t('job.allProfiles')}</option>
          <option value="h264_mp4">H.264 MP4</option>
          <option value="h264_mkv">H.264 MKV</option>
          <option value="h265_mp4">H.265 / HEVC</option>
          <option value="vp9_webm">WebM VP9</option>
        </select>

        <select
          value={filters.sort}
          onChange={(e) =>
            setFilters((v) => ({ ...v, sort: e.target.value as JobFilters['sort'] }))
          }
          className="form-input toolbar-select"
          aria-label={t('job.sort')}
        >
          <option value="newest">{t('job.sortNewest')}</option>
          <option value="oldest">{t('job.sortOldest')}</option>
          <option value="progress">{t('job.sortProgress')}</option>
        </select>

        <label className="inline-toggle" htmlFor="include-archived">
          <input
            id="include-archived"
            type="checkbox"
            className="form-checkbox"
            checked={filters.includeArchived}
            onChange={(e) => setFilters((v) => ({ ...v, includeArchived: e.target.checked }))}
          />
          <span>{t('job.showArchived')}</span>
        </label>

        {hasActiveFilters && (
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() =>
              setFilters({
                q: '',
                status: 'all',
                sort: 'newest',
                profile: '',
                sourceType: 'all',
                includeArchived: false,
              })
            }
          >
            <RotateCcw size={12} />
            <span>{t('job.resetFilters')}</span>
          </button>
        )}
      </div>

      <div className="panel-actions">
        <div className="toolbar-group" role="group" aria-label={t('job.selectionGroupAria')}>
          {selectedCount > 0 && (
            <>
              <span className="selected-count-pill font-mono tabular-nums">
                {t('job.selectedCount', { count: selectedCount })}
              </span>
              <button
                type="button"
                onClick={() => setSelectedJobIds(new Set())}
                className="btn btn-ghost-muted btn-sm"
                title={t('job.clearSelectionTitle')}
              >
                <X size={12} aria-hidden="true" />
                <span>{t('job.clearSelection')}</span>
              </button>
              <span className="toolbar-divider" role="separator" aria-orientation="vertical" />
            </>
          )}
          <button
            type="button"
            onClick={() => runBulkAction('start')}
            disabled={!selectedCount}
            className="btn btn-outline btn-sm"
            title={t('job.restartSelectedTitle')}
          >
            <Play size={12} aria-hidden="true" />
            <span>{t('job.restartSelected')}</span>
          </button>
          <button
            type="button"
            onClick={() => runBulkAction('cancel')}
            disabled={!selectedCount}
            className="btn btn-outline btn-sm"
            title={t('job.cancelSelectedTitle')}
          >
            <XCircle size={12} aria-hidden="true" />
            <span>{t('job.cancelSelected')}</span>
          </button>
          <button
            type="button"
            onClick={() => runBulkAction('archive')}
            disabled={!selectedCount}
            className="btn btn-outline btn-sm"
            title={t('job.archiveSelectedTitle')}
          >
            <Archive size={12} aria-hidden="true" />
            <span>{t('job.archiveSelected')}</span>
          </button>
          <button
            type="button"
            onClick={() => runBulkAction('delete')}
            disabled={!selectedCount}
            className="btn btn-danger btn-sm"
            title={t('job.deleteSelectedTitle')}
          >
            <Trash2 size={12} aria-hidden="true" />
            <span>{t('job.deleteSelected')}</span>
          </button>
        </div>

        <div className="toolbar-group" role="group" aria-label={t('job.queueCleanupGroupAria')}>
          <button
            type="button"
            onClick={onClearCompleted}
            disabled={completedCount === 0}
            className="btn btn-outline btn-sm"
            title={t('job.clearCompletedTitle')}
          >
            <CheckCheck size={13} aria-hidden="true" />
            <span>{t('job.clearCompleted')}</span>
            {completedCount > 0 && (
              <span className="btn-count-badge font-mono tabular-nums">{completedCount}</span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

export function JobList({
  jobsLoading,
  jobs,
  selectedJobIds,
  setSelectedJobIds,
  onOpenDetail,
  onCancelJob,
  onDeleteJob,
}: {
  jobsLoading: boolean;
  jobs: JobRecord[];
  selectedJobIds: Set<string>;
  setSelectedJobIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  onOpenDetail: (job: JobRecord) => void;
  onCancelJob: (id: string) => void;
  onDeleteJob: (id: string) => void;
}) {
  const { language, t } = useI18n();
  if (jobsLoading && !jobs.length) {
    return (
      <div className="skeleton-stack p-4" role="status" aria-label={t('job.loading')}>
        <div className="skeleton-row" />
        <div className="skeleton-row" />
        <div className="skeleton-row" />
        <div className="skeleton-row" />
      </div>
    );
  }

  if (!jobs.length) {
    return <EmptyState title={t('job.emptyTitle')} body={t('job.emptyBody')} />;
  }

  const allVisibleSelected = jobs.length > 0 && jobs.every((job) => selectedJobIds.has(job.id));

  const toggleAll = (checked: boolean) => {
    setSelectedJobIds((prev) => {
      const next = new Set(prev);
      if (checked) jobs.forEach((job) => next.add(job.id));
      else jobs.forEach((job) => next.delete(job.id));
      return next;
    });
  };

  return (
    <div className="table-container">
      <table className="data-table">
        <thead>
          <tr>
            <th style={{ width: '2.5rem' }}>
              <input
                type="checkbox"
                className="form-checkbox"
                checked={allVisibleSelected}
                onChange={(e) => toggleAll(e.target.checked)}
                aria-label={t('job.selectAll')}
              />
            </th>
            <th>{t('job.fileName')}</th>
            <th style={{ width: '7rem' }}>{t('job.profile')}</th>
            <th style={{ width: '11rem' }}>{t('job.progress')}</th>
            <th style={{ width: '7rem' }}>{t('job.target')}</th>
            <th style={{ width: '8rem' }}>{t('job.status')}</th>
            <th style={{ width: '3.5rem', textAlign: 'right' }}>{t('job.action')}</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => {
            const isSelected = selectedJobIds.has(job.id);
            const progress = getProgress(job);
            const variant = statusVariant(job.status);
            const name = job.input_filename || job.source_path || job.id;

            return (
              <tr
                key={job.id}
                className={`row-clickable ${isSelected ? 'selected' : ''}`}
                onClick={() => onOpenDetail(job)}
              >
                <td className="job-select-cell" onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    className="form-checkbox"
                    checked={isSelected}
                    aria-label={t('job.select', { name })}
                    onChange={(e) => {
                      setSelectedJobIds((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(job.id);
                        else next.delete(job.id);
                        return next;
                      });
                    }}
                  />
                </td>
                <td className="job-name-cell">
                  <div
                    className="font-medium text-primary truncate"
                    style={{ maxWidth: '260px' }}
                    title={name}
                  >
                    {name}
                  </div>
                </td>
                <td className="job-profile-cell font-mono text-muted text-xs truncate">
                  {job.profile || t('common.default')}
                </td>
                <td className="job-progress-cell">
                  <div className="progress-container">
                    <div className="progress-text tabular-nums">
                      <span>{progress}%</span>
                      {variant === 'running' && (
                        <span>
                          {job.progress_speed ? `${job.progress_speed} · ` : ''}
                          {formatEta(job.progress_eta_seconds, language)}
                        </span>
                      )}
                    </div>
                    <div className="progress-track">
                      <div
                        className={`progress-fill ${variant}`}
                        style={{ width: `${progress}%` }}
                      />
                    </div>
                  </div>
                </td>
                <td className="job-target-cell font-mono text-muted text-xs tabular-nums">
                  {job.status === 'queued' && job.queue_position
                    ? `#${job.queue_position} · ${formatEta(job.estimated_start_seconds, language)}`
                    : `${job.video_export}/${job.audio_export}`}
                </td>
                <td className="job-status-cell">
                  <div className="status-cell-stack">
                    <StatusBadge status={job.status} />
                    {!!job.warnings?.length && (
                      <span className="warning-count-pill" title={job.warnings.join('\n')}>
                        <AlertTriangle size={10} aria-hidden="true" />
                        <span>{job.warnings.length}</span>
                      </span>
                    )}
                  </div>
                </td>
                <td
                  className="job-action-cell"
                  style={{ textAlign: 'right' }}
                  onClick={(e) => e.stopPropagation()}
                >
                  {variant === 'queued' || variant === 'running' ? (
                    <button
                      type="button"
                      onClick={() => onCancelJob(job.id)}
                      className="btn-icon"
                      title={t('job.cancel')}
                      aria-label={t('job.cancelNamed', { name })}
                    >
                      <XCircle size={14} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onDeleteJob(job.id)}
                      className="btn-icon"
                      title={t('job.delete')}
                      aria-label={t('job.deleteNamed', { name })}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function BatchPanel({
  batches,
  onAction,
}: {
  batches: BatchSummaryDto[];
  onAction: (batchId: string, action: 'cancel' | 'retry' | 'archive' | 'delete') => void;
}) {
  const { t } = useI18n();
  if (!batches.length) return null;
  return (
    <div className="panel batch-panel">
      <div className="sidebar-header">
        <span className="sidebar-title">
          <Layers size={14} /> {t('batches.title')}
        </span>
      </div>
      <div className="batch-grid">
        {batches.slice(0, 8).map((batch) => (
          <article className="batch-card" key={batch.batch_id}>
            <div className="resource-label">
              <strong className="font-mono">{batch.batch_id.slice(0, 8)}</strong>
              <span>{batch.progress_percent}%</span>
            </div>
            <div className="progress-track">
              <div
                className="progress-fill running"
                style={{ width: `${batch.progress_percent}%` }}
              />
            </div>
            <p className="text-xs text-zinc-500">
              {t('batches.summary', {
                completed: batch.completed,
                running: batch.running,
                failed: batch.failed,
              })}
            </p>
            <div className="batch-actions">
              <button
                className="btn btn-outline"
                onClick={() => onAction(batch.batch_id, 'cancel')}
              >
                {t('common.cancel')}
              </button>
              <button className="btn btn-outline" onClick={() => onAction(batch.batch_id, 'retry')}>
                {t('common.retry')}
              </button>
              <button
                className="btn btn-outline"
                onClick={() => onAction(batch.batch_id, 'archive')}
              >
                {t('common.archive')}
              </button>
              <button className="btn btn-danger" onClick={() => onAction(batch.batch_id, 'delete')}>
                {t('common.delete')}
              </button>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}

export function SelectField({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  options: ReadonlyArray<readonly [string, string]>;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const id = React.useId();
  return (
    <div className="form-group">
      <label className="form-label" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        className="form-input"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
      >
        {!options.some(([optionValue]) => optionValue === value) && (
          <option value={value} disabled>
            {value.toUpperCase()}
          </option>
        )}
        {options.map(([optionValue, text]) => (
          <option value={optionValue} key={optionValue}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}
