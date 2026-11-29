import { useEffect, useId, useMemo, useState } from 'react';
import {
  CheckSquare,
  EyeOff,
  FileVideo,
  FolderOpen,
  Layers,
  Play,
  RefreshCw,
  Search,
  Square,
  X,
} from 'lucide-react';

import { scanMediaFolder } from '../api';
import { useI18n } from '../i18n';
import type { MediaFolderScanResponse, MediaScanFileDto } from '../models';
import { formatBytes } from '../utils/helpers';
import { ModalDialog } from './ModalDialog';

interface FolderConvertModalProps {
  open: boolean;
  rootKey: string;
  rootLabel: string;
  folderPath: string;
  submitting: boolean;
  audioCompatible: boolean;
  onClose: () => void;
  onAddToStaging: (files: MediaScanFileDto[], ignoredCount: number) => void;
  onConvertNow: (files: MediaScanFileDto[], ignoredCount: number) => Promise<void>;
}

export function FolderConvertModal({
  open,
  rootKey,
  rootLabel,
  folderPath,
  submitting,
  audioCompatible,
  onClose,
  onAddToStaging,
  onConvertNow,
}: FolderConvertModalProps) {
  const { t } = useI18n();
  const titleId = useId();
  const [recursive, setRecursive] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [scanResult, setScanResult] = useState<MediaFolderScanResponse | null>(null);
  const [ignoredPaths, setIgnoredPaths] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [extensionFilter, setExtensionFilter] = useState<string>('all');

  useEffect(() => {
    if (!open || !rootKey) return;
    let active = true;
    setLoading(true);
    setError('');
    setSearchQuery('');
    setExtensionFilter('all');
    setIgnoredPaths(new Set());

    void scanMediaFolder(rootKey, folderPath, recursive, 500)
      .then((result) => {
        if (!active) return;
        setScanResult(result);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setScanResult(null);
        setError(err instanceof Error ? err.message : t('folderConvert.scanFailed'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open, rootKey, folderPath, recursive, t]);

  const files = useMemo(() => scanResult?.files ?? [], [scanResult]);

  const extensions = useMemo(() => {
    const counts = new Map<string, number>();
    files.forEach((file) => {
      const ext = file.extension.toLowerCase();
      counts.set(ext, (counts.get(ext) ?? 0) + 1);
    });
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [files]);

  const subfolders = useMemo(() => {
    const map = new Map<string, MediaScanFileDto[]>();
    files.forEach((file) => {
      if (!file.folder) return;
      const list = map.get(file.folder) ?? [];
      list.push(file);
      map.set(file.folder, list);
    });
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [files]);

  const visibleFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return files.filter((file) => {
      if (extensionFilter !== 'all' && file.extension.toLowerCase() !== extensionFilter) {
        return false;
      }
      if (!q) return true;
      return (
        file.name.toLowerCase().includes(q) ||
        file.folder.toLowerCase().includes(q) ||
        file.rel_path.toLowerCase().includes(q)
      );
    });
  }, [extensionFilter, files, searchQuery]);

  const includedFiles = useMemo(
    () => files.filter((file) => !ignoredPaths.has(file.rel_path)),
    [files, ignoredPaths],
  );

  const selectedSizeBytes = useMemo(
    () => includedFiles.reduce((acc, file) => acc + file.size_bytes, 0),
    [includedFiles],
  );

  const toggleIgnore = (relPath: string) => {
    setIgnoredPaths((current) => {
      const next = new Set(current);
      if (next.has(relPath)) next.delete(relPath);
      else next.add(relPath);
      return next;
    });
  };

  const includeAllVisible = () => {
    setIgnoredPaths((current) => {
      const next = new Set(current);
      visibleFiles.forEach((file) => next.delete(file.rel_path));
      return next;
    });
  };

  const ignoreAllVisible = () => {
    setIgnoredPaths((current) => {
      const next = new Set(current);
      visibleFiles.forEach((file) => next.add(file.rel_path));
      return next;
    });
  };

  const invertVisible = () => {
    setIgnoredPaths((current) => {
      const next = new Set(current);
      visibleFiles.forEach((file) => {
        if (next.has(file.rel_path)) next.delete(file.rel_path);
        else next.add(file.rel_path);
      });
      return next;
    });
  };

  const toggleSubfolder = (folderFiles: MediaScanFileDto[]) => {
    setIgnoredPaths((current) => {
      const next = new Set(current);
      const allIgnored = folderFiles.every((file) => next.has(file.rel_path));
      folderFiles.forEach((file) => {
        if (allIgnored) next.delete(file.rel_path);
        else next.add(file.rel_path);
      });
      return next;
    });
  };

  const displayFolder = folderPath
    ? `${rootLabel} / ${folderPath}`
    : rootLabel || t('convert.root');
  const ignoredCount = files.length - includedFiles.length;

  return (
    <ModalDialog open={open} onClose={onClose} labelledBy={titleId} size="lg">
      <div className="dialog-shell">
        <header className="dialog-header">
          <div className="dialog-title-group">
            <div className="dialog-icon-badge">
              <FolderOpen size={18} />
            </div>
            <div>
              <h1 id={titleId} className="dialog-title">
                {t('folderConvert.title')}
              </h1>
              <p className="dialog-subtitle">{t('folderConvert.subtitle')}</p>
            </div>
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label={t('common.cancel')}
          >
            <X size={16} />
          </button>
        </header>

        <div className="dialog-body folder-modal-body">
          <div className="folder-modal-meta">
            <div className="folder-path-pill font-mono" title={displayFolder}>
              <FolderOpen size={13} />
              <span className="truncate">{displayFolder}</span>
            </div>
            <label className="inline-toggle">
              <input
                type="checkbox"
                className="form-checkbox"
                checked={recursive}
                onChange={(event) => setRecursive(event.target.checked)}
              />
              <span>{t('folderConvert.includeSubfolders')}</span>
            </label>
          </div>

          {scanResult?.truncated && (
            <div className="settings-note settings-note-warning" role="note">
              {t('folderConvert.truncated', { count: scanResult.total_count })}
            </div>
          )}

          {error && (
            <div className="form-alert-error" role="alert">
              {error}
            </div>
          )}

          {!loading && files.length > 0 && (
            <>
              <div className="folder-modal-toolbar">
                <div className="input-wrapper folder-search-wrap">
                  <input
                    type="text"
                    className="form-input has-icon"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder={t('folderConvert.searchPlaceholder')}
                  />
                  <Search size={14} className="input-icon" />
                </div>
                <div className="folder-bulk-buttons">
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={includeAllVisible}
                  >
                    <CheckSquare size={13} />
                    <span>{t('folderConvert.includeAll')}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={ignoreAllVisible}
                  >
                    <Square size={13} />
                    <span>{t('folderConvert.ignoreAll')}</span>
                  </button>
                  <button type="button" className="btn btn-outline btn-sm" onClick={invertVisible}>
                    <RefreshCw size={13} />
                    <span>{t('folderConvert.invert')}</span>
                  </button>
                </div>
              </div>

              {(extensions.length > 1 || subfolders.length > 0) && (
                <div className="folder-chips-row">
                  {extensions.length > 1 && (
                    <>
                      <button
                        type="button"
                        className={`filter-chip ${extensionFilter === 'all' ? 'active' : ''}`}
                        onClick={() => setExtensionFilter('all')}
                      >
                        {t('folderConvert.allExtensions')} ({files.length})
                      </button>
                      {extensions.map(([ext, count]) => (
                        <button
                          key={ext}
                          type="button"
                          className={`filter-chip ${extensionFilter === ext ? 'active' : ''}`}
                          onClick={() => setExtensionFilter(ext)}
                        >
                          .{ext} ({count})
                        </button>
                      ))}
                    </>
                  )}
                  {subfolders.length > 0 && subfolders.length <= 10 && (
                    <div className="subfolder-chips">
                      {subfolders.map(([subName, subFiles]) => {
                        const allIgnored = subFiles.every((f) => ignoredPaths.has(f.rel_path));
                        return (
                          <button
                            key={subName}
                            type="button"
                            className={`filter-chip subfolder-chip ${allIgnored ? 'ignored' : ''}`}
                            onClick={() => toggleSubfolder(subFiles)}
                            title={t('folderConvert.subfolderToggle', { folder: subName })}
                          >
                            <FolderOpen size={11} />
                            <span>{subName}</span>
                            <span className="font-mono">({subFiles.length})</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          <div className="folder-file-list">
            {loading ? (
              <div className="skeleton-stack p-4">
                <div className="skeleton-row" />
                <div className="skeleton-row" />
                <div className="skeleton-row" />
                <div className="skeleton-row" />
                <p className="text-xs text-muted text-center mt-2">{t('folderConvert.scanning')}</p>
              </div>
            ) : visibleFiles.length ? (
              visibleFiles.map((file) => {
                const ignored = ignoredPaths.has(file.rel_path);
                return (
                  <div
                    key={file.rel_path}
                    className={`folder-file-row ${ignored ? 'is-ignored' : ''}`}
                    onClick={() => toggleIgnore(file.rel_path)}
                  >
                    <input
                      type="checkbox"
                      className="form-checkbox"
                      checked={!ignored}
                      onChange={() => toggleIgnore(file.rel_path)}
                      onClick={(event) => event.stopPropagation()}
                      aria-label={file.name}
                    />
                    <FileVideo size={15} className="folder-file-icon" />
                    <div className="folder-file-info">
                      <div className="folder-file-name truncate" title={file.rel_path}>
                        {file.name}
                      </div>
                      <div className="folder-file-meta">
                        {file.folder && <span className="folder-sub-tag">{file.folder}</span>}
                        <span className="ext-pill">.{file.extension}</span>
                        <span className="font-mono tabular-nums">
                          {formatBytes(file.size_bytes)}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`btn btn-sm ${ignored ? 'btn-outline' : 'btn-ghost-muted'}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleIgnore(file.rel_path);
                      }}
                    >
                      {ignored ? (
                        <>
                          <Layers size={12} />
                          <span>{t('folderConvert.include')}</span>
                        </>
                      ) : (
                        <>
                          <EyeOff size={12} />
                          <span>{t('folderConvert.ignore')}</span>
                        </>
                      )}
                    </button>
                  </div>
                );
              })
            ) : (
              <div className="p-8 text-center text-muted text-xs">{t('folderConvert.empty')}</div>
            )}
          </div>
        </div>

        <footer className="dialog-footer folder-modal-footer">
          <div className="folder-summary font-mono tabular-nums">
            {t('folderConvert.summary', {
              selected: includedFiles.length,
              total: files.length,
              ignored: ignoredCount,
              size: formatBytes(selectedSizeBytes),
            })}
          </div>
          <div className="dialog-actions">
            <button type="button" className="btn btn-outline" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn-outline"
              disabled={!includedFiles.length || loading}
              onClick={() => {
                onAddToStaging(includedFiles, ignoredCount);
                onClose();
              }}
            >
              <Layers size={14} />
              <span>{t('folderConvert.addToStaging', { count: includedFiles.length })}</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!includedFiles.length || loading || submitting || !audioCompatible}
              onClick={() => {
                void onConvertNow(includedFiles, ignoredCount).then(() => onClose());
              }}
            >
              <Play size={14} />
              <span>{t('folderConvert.convertNow', { count: includedFiles.length })}</span>
            </button>
          </div>
        </footer>
      </div>
    </ModalDialog>
  );
}
