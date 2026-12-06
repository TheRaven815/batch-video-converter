import { Activity, AlertTriangle, CheckCircle2, Clock, Layers, Plus } from 'lucide-react';
import { useLocation, useParams } from 'wouter';

import { downloadOutput } from '../api';
import {
  BatchPanel,
  JobControls,
  JobDetailDrawer,
  JobList,
  OutputsPanel,
  SystemResourcesPanel,
} from '../components/ui';
import { useAppContext } from '../context/AppContext';
import { useI18n } from '../i18n';
import type { JobStatus } from '../models';

export default function DashboardPage() {
  const app = useAppContext();
  const { t } = useI18n();
  const [, navigate] = useLocation();
  const { jobId } = useParams();
  const detailJob = jobId ? (app.jobs.find((job) => job.id === jobId) ?? null) : null;

  const metrics: Array<{
    key: JobStatus | 'all';
    title: string;
    value: number;
    caption: string;
    tone: string;
    Icon: typeof Layers;
  }> = [
    {
      key: 'all',
      title: t('dashboard.totalJobs'),
      value: app.summary.all,
      caption: t('dashboard.activeDone'),
      tone: 'neutral',
      Icon: Layers,
    },
    {
      key: 'queued',
      title: t('dashboard.queued'),
      value: app.summary.queued,
      caption: t('dashboard.waiting'),
      tone: 'warning',
      Icon: Clock,
    },
    {
      key: 'running',
      title: t('dashboard.running'),
      value: app.summary.running,
      caption: t('dashboard.processing'),
      tone: 'info',
      Icon: Activity,
    },
    {
      key: 'completed',
      title: t('dashboard.completed'),
      value: app.summary.completed,
      caption: t('dashboard.success'),
      tone: 'success',
      Icon: CheckCircle2,
    },
    {
      key: 'failed',
      title: t('dashboard.failed'),
      value: app.summary.failed,
      caption: t('dashboard.errors'),
      tone: 'danger',
      Icon: AlertTriangle,
    },
  ];

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">{t('dashboard.title')}</h1>
          <p className="page-subtitle">{t('dashboard.subtitle')}</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => navigate('/convert')}>
          <Plus size={14} />
          <span>{t('dashboard.newJob')}</span>
        </button>
      </div>

      <div className="metrics-grid">
        {metrics.map(({ key, title, value, caption, tone, Icon }) => {
          const active = app.filters.status === key;
          return (
            <button
              type="button"
              className={`metric-card metric-tone-${tone} ${active ? 'metric-active' : ''}`}
              key={key}
              onClick={() =>
                app.setFilters((current) => ({
                  ...current,
                  status: current.status === key && key !== 'all' ? 'all' : key,
                }))
              }
            >
              <div className="metric-top-row">
                <span className="metric-title">{title}</span>
                <span className={`metric-icon metric-icon-${tone}`}>
                  <Icon size={14} aria-hidden="true" />
                </span>
              </div>
              <div className="metric-value-row">
                <span className="metric-value font-mono tabular-nums">{value}</span>
                <span className="text-2xs text-muted">{caption}</span>
              </div>
            </button>
          );
        })}
      </div>

      <div className="dashboard-grid">
        <div className="dashboard-main">
          <div className="panel">
            <JobControls
              filters={app.filters}
              setFilters={app.setFilters}
              selectedCount={app.selectedJobIds.size}
              completedCount={app.completedClearableCount}
              setSelectedJobIds={app.setSelectedJobIds}
              runBulkAction={app.runBulkAction}
              onClearCompleted={app.handleClearCompletedJobs}
            />
            <JobList
              jobsLoading={app.jobsLoading}
              jobs={app.filteredJobs}
              selectedJobIds={app.selectedJobIds}
              setSelectedJobIds={app.setSelectedJobIds}
              onOpenDetail={(job) => navigate(`/jobs/${encodeURIComponent(job.id)}`)}
              onCancelJob={app.handleCancelJob}
              onDeleteJob={app.handleDeleteJob}
            />
            {app.hasNextJobs && (
              <div className="load-more-wrap">
                <button
                  type="button"
                  className="btn btn-outline load-more"
                  onClick={app.loadMoreJobs}
                >
                  {t('dashboard.loadMoreJobs')}
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="dashboard-sidebar">
          <OutputsPanel
            outputs={app.outputs}
            onDownload={(filename) =>
              void downloadOutput(filename).catch(() =>
                app.showToast(t('toast.downloadFailed', { filename }), 'error'),
              )
            }
            onClear={app.handleClearOutputs}
            onDelete={app.handleDeleteOutput}
          />
          {app.hasNextOutputs && (
            <button
              type="button"
              className="btn btn-outline load-more"
              onClick={app.loadMoreOutputs}
            >
              {t('dashboard.loadMoreOutputs')}
            </button>
          )}
          <SystemResourcesPanel workerHealth={app.workerHealth} />
        </div>
      </div>

      <BatchPanel batches={app.batches} onAction={app.runBatchAction} />

      <JobDetailDrawer job={detailJob} onClose={() => navigate('/dashboard')} />
    </>
  );
}
