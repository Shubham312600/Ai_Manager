import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArrowLeftRight,
  Binary,
  Bookmark,
  Columns2,
  Copy,
  FileCode2,
  FilePlus,
  Folder,
  FolderPlus,
  Info,
  MoveRight,
  Package,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import type { FileEntry, FileProperties, RecycleBinEntry, UserBookmark } from '../types/workstation';
import { api, formatBytes } from '../services/api';

interface FileManagerViewProps {
  initialDualPane?: boolean;
  bookmarks: UserBookmark[];
  onAddBookmark: (label: string, path: string, kind: 'folder' | 'file' | 'apk') => void;
  onRemoveBookmark: (id: string) => void;
  onOpenInCodeStudio: (path: string) => void;
  onOpenInHex: (path: string) => void;
  onOpenInArchive: (path: string) => void;
  onOpenInApk: (path: string, mode?: 'workshop' | 'explorer') => void;
  onWorkspaceMutated?: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

interface PaneState {
  path: string;
  parentPath: string | null;
  entries: FileEntry[];
  selectedPath: string | null;
  loading: boolean;
  filter: string;
  sortBy: 'name' | 'size' | 'modified';
  sortDir: 'asc' | 'desc';
  showHidden: boolean;
}

const initialPane = (path: string): PaneState => ({
  path,
  parentPath: null,
  entries: [],
  selectedPath: null,
  loading: true,
  filter: '',
  sortBy: 'name',
  sortDir: 'asc',
  showHidden: false,
});

export const FileManagerView: React.FC<FileManagerViewProps> = ({
  initialDualPane = true,
  bookmarks,
  onAddBookmark,
  onRemoveBookmark,
  onOpenInCodeStudio,
  onOpenInHex,
  onOpenInArchive,
  onOpenInApk,
  onWorkspaceMutated,
  onNotify,
}) => {
  const [dualPane, setDualPane] = useState(initialDualPane);
  const [leftPane, setLeftPane] = useState<PaneState>(() => initialPane('projects'));
  const [rightPane, setRightPane] = useState<PaneState>(() => initialPane('apks'));
  const paneRef = useRef<{ left: PaneState; right: PaneState }>({
    left: leftPane,
    right: rightPane,
  });
  paneRef.current.left = leftPane;
  paneRef.current.right = rightPane;

  const [activeSide, setActiveSide] = useState<'left' | 'right'>('left');

  const [showRecycle, setShowRecycle] = useState(false);
  const [recycleEntries, setRecycleEntries] = useState<RecycleBinEntry[]>([]);
  const [properties, setProperties] = useState<FileProperties | null>(null);

  const [newItemModal, setNewItemModal] = useState<{ side: 'left' | 'right'; type: 'file' | 'folder' } | null>(null);
  const [newItemName, setNewItemName] = useState('');
  const [renameTarget, setRenameTarget] = useState<{ side: 'left' | 'right'; entry: FileEntry } | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<
    { path: string; name: string; isDirectory: boolean; matchLine?: number; snippet?: string }[] | null
  >(null);

  const leftUploadInputRef = useRef<HTMLInputElement | null>(null);
  const rightUploadInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadState, setUploadState] = useState<{
    side: 'left' | 'right';
    fileName: string;
    loaded: number;
    total: number;
    percent: number;
  } | null>(null);
  const [recentUploadedApk, setRecentUploadedApk] = useState<{ path: string; name: string } | null>(null);

  useEffect(() => {
    setDualPane(initialDualPane);
  }, [initialDualPane]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (newItemModal) setNewItemModal(null);
      else if (renameTarget) setRenameTarget(null);
      else if (properties) setProperties(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [newItemModal, renameTarget, properties]);

  const loadPane = useCallback(
    async (side: 'left' | 'right', targetPath?: string, overrides?: Partial<PaneState>) => {
      const setter = side === 'left' ? setLeftPane : setRightPane;
      const base = paneRef.current[side];
      const snap: PaneState = {
        ...base,
        ...overrides,
        path: targetPath ?? overrides?.path ?? base.path,
        loading: true,
      };
      paneRef.current[side] = snap;
      setter(snap);
      const reqPath = snap.path === '/' ? '' : snap.path;
      try {
        const res = await api.listFiles(reqPath, {
          hidden: snap.showHidden,
          sortBy: snap.sortBy,
          sortDir: snap.sortDir,
          filter: snap.filter,
        });
        setter((prev) => {
          const next: PaneState = {
            ...prev,
            path: res.path,
            parentPath: res.parentPath,
            entries: res.entries,
            loading: false,
          };
          paneRef.current[side] = next;
          return next;
        });
      } catch (err) {
        setter((prev) => {
          const next = { ...prev, loading: false };
          paneRef.current[side] = next;
          return next;
        });
        onNotify(err instanceof Error ? err.message : 'Failed to list directory', 'error');
      }
    },
    [onNotify],
  );

  useEffect(() => {
    void loadPane('left', 'projects');
    void loadPane('right', 'apks');
  }, [loadPane]);

  const loadRecycle = async () => {
    try {
      const res = await api.listRecycleBin();
      setRecycleEntries(res.entries);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load recycle bin', 'error');
    }
  };

  const handleOpenEntry = (side: 'left' | 'right', entry: FileEntry) => {
    if (entry.isDirectory) {
      loadPane(side, entry.path);
      return;
    }
    if (entry.mimeCategory === 'apk') {
      onOpenInApk(entry.path);
    } else if (entry.mimeCategory === 'archive') {
      onOpenInArchive(entry.path);
    } else if (entry.mimeCategory === 'binary') {
      onOpenInHex(entry.path);
    } else {
      onOpenInCodeStudio(entry.path);
    }
  };

  const refreshAffectedPanes = useCallback(
    async (primarySide: 'left' | 'right', explicitPath?: string) => {
      const primaryPane = paneRef.current[primarySide];
      const primaryPath = explicitPath ?? primaryPane.path;
      const oppositeSide: 'left' | 'right' = primarySide === 'left' ? 'right' : 'left';
      const oppositePane = paneRef.current[oppositeSide];

      const normPrimary = primaryPath === '/' ? '' : primaryPath;
      const normOpposite = oppositePane.path === '/' ? '' : oppositePane.path;
      const related =
        dualPane &&
        (normOpposite === normPrimary ||
          normOpposite.startsWith(`${normPrimary}/`) ||
          normPrimary.startsWith(`${normOpposite}/`) ||
          normPrimary === '' ||
          normOpposite === '');

      await loadPane(primarySide, primaryPath);
      if (related) {
        await loadPane(oppositeSide, oppositePane.path);
      }
    },
    [dualPane, loadPane],
  );

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newItemModal || !newItemName.trim()) return;
    const pane = paneRef.current[newItemModal.side];
    try {
      await api.createEntry(pane.path === '/' ? '' : pane.path, newItemName.trim(), newItemModal.type);
      onNotify(`Created ${newItemModal.type} "${newItemName.trim()}"`);
      const side = newItemModal.side;
      setNewItemModal(null);
      setNewItemName('');
      await refreshAffectedPanes(side, pane.path);
      onWorkspaceMutated?.();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Creation failed', 'error');
    }
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget || !renameValue.trim()) return;
    try {
      await api.renameEntry(renameTarget.entry.path, renameValue.trim());
      onNotify(`Renamed to "${renameValue.trim()}"`);
      const side = renameTarget.side;
      setRenameTarget(null);
      setRenameValue('');
      await refreshAffectedPanes(side);
      onWorkspaceMutated?.();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Rename failed', 'error');
    }
  };

  const handleDelete = async (side: 'left' | 'right', entry: FileEntry) => {
    try {
      await api.deleteEntry(entry.path, false);
      onNotify(`Moved "${entry.name}" to Recycle Bin`);
      await refreshAffectedPanes(side);
      onWorkspaceMutated?.();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Delete failed', 'error');
    }
  };

  const handleTransferToOpposite = async (fromSide: 'left' | 'right', entry: FileEntry, mode: 'copy' | 'move') => {
    const destPane = paneRef.current[fromSide === 'left' ? 'right' : 'left'];
    try {
      await api.transferEntry(entry.path, destPane.path === '/' ? '' : destPane.path, mode);
      onNotify(`${mode === 'copy' ? 'Copied' : 'Moved'} "${entry.name}" to ${destPane.path}`);
      loadPane('left');
      loadPane('right');
      onWorkspaceMutated?.();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Transfer failed', 'error');
    }
  };

  const handleUpload = async (side: 'left' | 'right', file: File) => {
    const pane = paneRef.current[side];
    const targetDir = pane.path === '/' ? '' : pane.path;
    setUploadState({ side, fileName: file.name, loaded: 0, total: file.size, percent: 0 });
    try {
      const res = await api.uploadFile(file, targetDir, (progress) => {
        setUploadState({
          side,
          fileName: file.name,
          loaded: progress.loaded,
          total: progress.total,
          percent: progress.percent,
        });
      });
      onNotify(`Uploaded ${file.name} (${formatBytes(res.size)})`);
      if (/\.(apk|apks|xapk)$/i.test(file.name)) {
        setRecentUploadedApk({ path: res.path, name: file.name });
      }
      await refreshAffectedPanes(side);
      onWorkspaceMutated?.();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Upload failed', 'error');
    } finally {
      setUploadState(null);
    }
  };

  const handleGlobalSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) {
      setSearchResults(null);
      return;
    }
    try {
      const res = await api.searchFiles(searchQuery.trim(), '', true);
      setSearchResults(res.matches);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Search failed', 'error');
    }
  };

  const renderPane = (side: 'left' | 'right', pane: PaneState) => {
    const isFocused = activeSide === side;
    const selectedEntry = pane.entries.find((e) => e.path === pane.selectedPath) ?? null;

    return (
      <div
        onClick={() => setActiveSide(side)}
        className={`flex flex-col bg-panel border rounded-xl overflow-hidden min-h-[520px] ${
          isFocused ? 'border-cyan-500/50' : 'border-slate-800/90'
        }`}
      >
        {/* Pane Toolbar */}
        <div className="px-4 py-3 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2 bg-subtle">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => loadPane(side, '')}
              className="text-xs font-mono text-cyan-400 hover:underline whitespace-nowrap"
            >
              workspace
            </button>
            {pane.path !== '/' &&
              pane.path.split('/').map((seg, i, arr) => {
                const target = arr.slice(0, i + 1).join('/');
                return (
                  <React.Fragment key={target}>
                    <span className="text-slate-600">/</span>
                    <button
                      type="button"
                      onClick={() => loadPane(side, target)}
                      className="text-xs font-mono text-slate-200 hover:text-cyan-300 truncate max-w-[140px]"
                    >
                      {seg}
                    </button>
                  </React.Fragment>
                );
              })}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label={`New file in ${side} pane`}
              onClick={() => setNewItemModal({ side, type: 'file' })}
              className="p-1.5 rounded-lg text-slate-300 hover:bg-slate-800 hover:text-cyan-300"
              title="New File"
            >
              <FilePlus className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label={`New folder in ${side} pane`}
              onClick={() => setNewItemModal({ side, type: 'folder' })}
              className="p-1.5 rounded-lg text-slate-300 hover:bg-slate-800 hover:text-cyan-300"
              title="New Folder"
            >
              <FolderPlus className="w-4 h-4" />
            </button>
            <input
              ref={side === 'left' ? leftUploadInputRef : rightUploadInputRef}
              type="file"
              aria-label={`Choose file to upload to ${side} pane`}
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleUpload(side, f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              aria-label={`Upload file or APK to ${side} pane`}
              disabled={Boolean(uploadState)}
              onClick={(e) => {
                e.stopPropagation();
                (side === 'left' ? leftUploadInputRef : rightUploadInputRef).current?.click();
              }}
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium text-cyan-300 bg-cyan-500/10 border border-cyan-500/30 hover:bg-cyan-500/20 disabled:opacity-50"
              title="Upload file or APK (up to 2 GB)"
            >
              <Upload className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Upload</span>
            </button>
            <button
              type="button"
              aria-label={`Bookmark ${pane.path}`}
              onClick={() =>
                onAddBookmark(pane.path === '/' ? 'Workspace Root' : pane.path.split('/').pop() || pane.path, pane.path, 'folder')
              }
              className="p-1.5 rounded-lg text-slate-300 hover:bg-slate-800 hover:text-cyan-300"
              title="Bookmark this folder"
            >
              <Bookmark className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label={`Refresh ${side} pane`}
              onClick={() => loadPane(side, pane.path)}
              className="p-1.5 rounded-lg text-slate-300 hover:bg-slate-800 hover:text-cyan-300"
              title="Refresh"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Filter & Sort Row */}
        <div className="px-4 py-2 border-b border-slate-800/70 flex flex-wrap items-center gap-2 text-xs">
          <input
            type="text"
            aria-label={`Filter ${side} directory`}
            value={pane.filter}
            onChange={(e) => loadPane(side, pane.path, { filter: e.target.value })}
            placeholder="Filter current folder..."
            className="flex-1 min-w-[140px] bg-canvas border border-slate-800 rounded-md px-2.5 py-1 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
          />
          <select
            aria-label={`Sort ${side} pane`}
            value={pane.sortBy}
            onChange={(e) => loadPane(side, pane.path, { sortBy: e.target.value as PaneState['sortBy'] })}
            className="bg-canvas border border-slate-800 rounded-md px-2 py-1 text-xs text-slate-300"
          >
            <option value="name">Name</option>
            <option value="size">Size</option>
            <option value="modified">Modified</option>
          </select>
          <button
            type="button"
            aria-label={`Sort direction ${pane.sortDir === 'asc' ? 'ascending' : 'descending'} for ${side} pane`}
            onClick={() => loadPane(side, pane.path, { sortDir: pane.sortDir === 'asc' ? 'desc' : 'asc' })}
            className="px-2 py-1 rounded-md bg-canvas border border-slate-800 text-[11px] font-mono text-slate-300 hover:border-cyan-500/50 whitespace-nowrap"
          >
            {pane.sortDir === 'asc' ? 'Asc' : 'Desc'}
          </button>
          <button
            type="button"
            aria-pressed={pane.showHidden}
            onClick={() => loadPane(side, pane.path, { showHidden: !pane.showHidden })}
            className={`px-2 py-1 rounded-md border text-[11px] font-mono whitespace-nowrap ${
              pane.showHidden
                ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                : 'bg-canvas border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            Dotfiles
          </button>
        </div>

        {/* Live Chunked Upload Progress Bar */}
        {uploadState && uploadState.side === side && (
          <div className="px-4 py-2.5 border-b border-cyan-500/30 bg-cyan-500/10 space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-2 font-mono text-cyan-200">
              <span className="truncate">Uploading {uploadState.fileName}...</span>
              <span className="shrink-0">
                {uploadState.percent}% ({formatBytes(uploadState.loaded)} / {formatBytes(uploadState.total)})
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-cyan-400 transition-all duration-150"
                style={{ width: `${Math.max(4, uploadState.percent)}%` }}
              />
            </div>
          </div>
        )}

        {/* File Rows */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-800/60">
          {pane.parentPath !== null && (
            <button
              type="button"
              onClick={() => loadPane(side, pane.parentPath === '/' ? '' : pane.parentPath ?? '')}
              className="w-full px-4 py-2.5 flex items-center gap-3 text-left text-xs font-mono text-slate-400 hover:bg-elevated/60"
            >
              <Folder className="w-4 h-4 text-slate-500" />
              <span>.. (Parent Directory)</span>
            </button>
          )}
          {pane.loading ? (
            <div className="p-6 text-xs text-slate-500">Loading directory...</div>
          ) : pane.entries.length === 0 ? (
            <div className="p-8 text-center space-y-3">
              <p className="text-xs text-slate-500">
                {pane.path === 'apks'
                  ? 'No APKs uploaded yet. Upload any Android .apk / .apks / .xapk (up to 2 GB) to inspect its live code.'
                  : 'Empty directory.'}
              </p>
              <button
                type="button"
                disabled={Boolean(uploadState)}
                onClick={(e) => {
                  e.stopPropagation();
                  (side === 'left' ? leftUploadInputRef : rightUploadInputRef).current?.click();
                }}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400 disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5" />
                {pane.path === 'apks' ? 'Upload APK (up to 2 GB)' : 'Upload File or APK'}
              </button>
            </div>
          ) : (
            pane.entries.map((entry) => {
              const selected = pane.selectedPath === entry.path;
              return (
                <div
                  key={entry.path}
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleOpenEntry(side, entry);
                    else if (e.key === ' ') {
                      e.preventDefault();
                      (side === 'left' ? setLeftPane : setRightPane)((prev) => ({ ...prev, selectedPath: entry.path }));
                    }
                  }}
                  onClick={() =>
                    (side === 'left' ? setLeftPane : setRightPane)((prev) => ({
                      ...prev,
                      selectedPath: entry.path,
                    }))
                  }
                  onDoubleClick={() => handleOpenEntry(side, entry)}
                  className={`px-4 py-2.5 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                    selected ? 'bg-cyan-500/12' : 'hover:bg-elevated/55'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {entry.isDirectory ? (
                      <Folder className="w-4 h-4 text-cyan-400 shrink-0" />
                    ) : entry.mimeCategory === 'apk' ? (
                      <Package className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : entry.mimeCategory === 'archive' ? (
                      <Archive className="w-4 h-4 text-amber-400 shrink-0" />
                    ) : (
                      <FileCode2 className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <p className="text-sm text-slate-100 truncate">{entry.name}</p>
                      <p className="text-[11px] font-mono text-slate-500">
                        {entry.permissions} · {entry.isDirectory ? 'Folder' : formatBytes(entry.size)}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {entry.mimeCategory === 'apk' && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenInApk(entry.path, 'explorer');
                        }}
                        className="px-2.5 py-1 rounded text-[11px] font-semibold bg-cyan-500 text-slate-950 hover:bg-cyan-400 whitespace-nowrap"
                      >
                        Live Code
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenEntry(side, entry);
                      }}
                      className="px-2 py-1 rounded text-[11px] font-medium text-cyan-300 hover:bg-cyan-500/15 whitespace-nowrap"
                    >
                      {entry.isDirectory ? 'Open' : entry.mimeCategory === 'apk' ? 'Inspect' : 'Edit'}
                    </button>
                    {!entry.isDirectory && (
                      <button
                        type="button"
                        aria-label={`Hex view ${entry.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenInHex(entry.path);
                        }}
                        className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                        title="Open in Hex Editor"
                      >
                        <Binary className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={`Properties of ${entry.name}`}
                      onClick={async (e) => {
                        e.stopPropagation();
                        try {
                          setProperties(await api.getFileProperties(entry.path));
                        } catch (err) {
                          onNotify(err instanceof Error ? err.message : 'Failed to inspect properties', 'error');
                        }
                      }}
                      className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                      title="Properties & Checksums"
                    >
                      <Info className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${entry.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDelete(side, entry);
                      }}
                      className="p-1 rounded text-slate-400 hover:text-rose-400 hover:bg-rose-500/10"
                      title="Move to Recycle Bin"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Pane Selection Footer Actions */}
        {selectedEntry && (
          <div className="px-4 py-2.5 border-t border-slate-800/80 bg-subtle flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-mono text-slate-300 truncate max-w-[200px]">{selectedEntry.name}</span>
            <div className="flex items-center gap-2">
              {dualPane && (
                <>
                  <button
                    type="button"
                    onClick={() => handleTransferToOpposite(side, selectedEntry, 'copy')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-elevated border border-slate-700 text-slate-200 hover:border-cyan-500/50 whitespace-nowrap"
                  >
                    <Copy className="w-3 h-3" />
                    Copy to {side === 'left' ? 'Right' : 'Left'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTransferToOpposite(side, selectedEntry, 'move')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-elevated border border-slate-700 text-slate-200 hover:border-cyan-500/50 whitespace-nowrap"
                  >
                    <MoveRight className="w-3 h-3" />
                    Move
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  setRenameTarget({ side, entry: selectedEntry });
                  setRenameValue(selectedEntry.name);
                }}
                className="px-2.5 py-1 rounded bg-elevated border border-slate-700 text-slate-200 hover:border-cyan-500/50"
              >
                Rename
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="p-6 max-w-[1480px] mx-auto space-y-5">
      {/* Top Action Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-50">Advanced File Manager</h1>
          <p className="text-xs text-slate-400">
            Confined workspace filesystem with dual-pane transfers, SHA-256 checksums, bookmarks, and recoverable Recycle Bin.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 w-full md:w-auto">
          <form onSubmit={handleGlobalSearch} className="flex items-center gap-1.5 flex-1 sm:flex-none min-w-0">
            <div className="relative flex-1 sm:flex-none min-w-0">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                aria-label="Search workspace files and contents"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search files & content..."
                className="pl-8 pr-3 py-1.5 w-full sm:w-52 bg-panel border border-slate-800 rounded-lg text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
              />
            </div>
            <button
              type="submit"
              className="px-3 py-1.5 rounded-lg bg-elevated border border-slate-700 text-xs font-medium text-slate-200 hover:border-cyan-500/50 whitespace-nowrap shrink-0"
            >
              Search
            </button>
          </form>

          <div className="flex items-center p-0.5 bg-panel border border-slate-800 rounded-lg shrink-0">
            <button
              type="button"
              onClick={() => setDualPane(false)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
                !dualPane ? 'bg-elevated text-cyan-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Square className="w-3.5 h-3.5" />
              Single
            </button>
            <button
              type="button"
              onClick={() => setDualPane(true)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
                dualPane ? 'bg-elevated text-cyan-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Columns2 className="w-3.5 h-3.5" />
              Dual Pane
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setShowRecycle(!showRecycle);
              if (!showRecycle) loadRecycle();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-panel border border-slate-800 text-xs font-medium text-slate-300 hover:border-cyan-500/50 whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Recycle Bin
          </button>
        </div>
      </div>

      {/* Uploaded APK Quick Live Code Banner */}
      {recentUploadedApk && (
        <div className="bg-emerald-950/30 border border-emerald-500/40 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5 min-w-0">
            <Package className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="text-slate-100 truncate">
              Uploaded <strong className="font-mono text-emerald-300">{recentUploadedApk.name}</strong> — ready for live reverse engineering.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onOpenInApk(recentUploadedApk.path, 'explorer')}
              className="px-3 py-1.5 rounded-lg bg-cyan-500 text-slate-950 font-semibold hover:bg-cyan-400 whitespace-nowrap"
            >
              Open Live Code
            </button>
            <button
              type="button"
              onClick={() => onOpenInApk(recentUploadedApk.path, 'workshop')}
              className="px-3 py-1.5 rounded-lg bg-elevated border border-slate-700 text-slate-200 hover:border-cyan-500/50 whitespace-nowrap"
            >
              APK Workshop
            </button>
            <button
              type="button"
              onClick={() => setRecentUploadedApk(null)}
              className="px-2 py-1 text-slate-400 hover:text-slate-200"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Bookmarks Strip */}
      {bookmarks.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-500">Bookmarks:</span>
          {bookmarks.map((bm) => (
            <div key={bm.id} className="inline-flex items-center gap-1 bg-panel border border-slate-800 rounded-md px-2.5 py-1">
              <button
                type="button"
                onClick={() => {
                  if (bm.kind === 'apk') onOpenInApk(bm.path);
                  else if (bm.kind === 'file') onOpenInCodeStudio(bm.path);
                  else loadPane(activeSide, bm.path === '/' ? '' : bm.path);
                }}
                className="text-slate-200 hover:text-cyan-300 font-mono"
              >
                {bm.label}
              </button>
              <button
                type="button"
                aria-label={`Remove bookmark ${bm.label}`}
                onClick={() => onRemoveBookmark(bm.id)}
                className="text-slate-500 hover:text-rose-400 ml-1"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Search Results Drawer */}
      {searchResults !== null && (
        <div className="bg-panel border border-slate-800 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-slate-200">
              Search Results for "{searchQuery}" · {searchResults.length} matches
            </h2>
            <button
              type="button"
              onClick={() => {
                setSearchResults(null);
                setSearchQuery('');
              }}
              className="text-xs text-slate-400 hover:text-slate-200"
            >
              Clear
            </button>
          </div>
          {searchResults.length === 0 ? (
            <p className="text-xs text-slate-500">No files or text lines matched.</p>
          ) : (
            <div className="divide-y divide-slate-800/70 max-h-48 overflow-y-auto">
              {searchResults.map((m, idx) => (
                <div key={`${m.path}_${idx}`} className="py-2 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <p className="font-mono text-cyan-300 truncate">
                      {m.path}
                      {m.matchLine ? `:${m.matchLine}` : ''}
                    </p>
                    {m.snippet && <p className="font-mono text-slate-400 truncate">{m.snippet}</p>}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (m.isDirectory) {
                        loadPane(activeSide, m.path);
                      } else if (/\.(apk|apks|xapk)$/i.test(m.path)) {
                        onOpenInApk(m.path);
                      } else if (/\.(zip|tar|gz|tgz|jar|aab)$/i.test(m.path)) {
                        onOpenInArchive(m.path);
                      } else if (/\.(dex|so|png|jpe?g|webp|gif|pdf|bin|class|arsc|wasm)$/i.test(m.path)) {
                        onOpenInHex(m.path);
                      } else {
                        onOpenInCodeStudio(m.path);
                      }
                    }}
                    className="px-2.5 py-1 rounded bg-elevated text-slate-200 hover:text-cyan-300 whitespace-nowrap"
                  >
                    Open
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Recycle Bin Panel */}
      {showRecycle && (
        <div className="bg-panel border border-slate-800 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">Recycle Bin ({recycleEntries.length})</h2>
            <div className="flex items-center gap-2">
              {recycleEntries.length > 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await api.purgeRecycleBin();
                      onNotify('Recycle Bin emptied');
                      await loadRecycle();
                      onWorkspaceMutated?.();
                    } catch (err) {
                      onNotify(err instanceof Error ? err.message : 'Failed to empty Recycle Bin', 'error');
                    }
                  }}
                  className="px-3 py-1 rounded-lg bg-rose-500/15 text-rose-300 border border-rose-500/30 text-xs"
                >
                  Empty Permanently
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowRecycle(false)}
                className="text-xs text-slate-400 hover:text-slate-200"
              >
                Close
              </button>
            </div>
          </div>
          {recycleEntries.length === 0 ? (
            <p className="text-xs text-slate-500">Recycle Bin is empty.</p>
          ) : (
            <div className="divide-y divide-slate-800/70">
              {recycleEntries.map((item) => (
                <div key={item.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div>
                    <p className="text-slate-200 font-medium">{item.name}</p>
                    <p className="font-mono text-slate-500">
                      Original: {item.originalPath} · {new Date(item.deletedAt).toLocaleString()}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const res = await api.restoreRecycleBin(item.id);
                        onNotify(`Restored to ${res.restoredPath}`);
                        loadRecycle();
                        loadPane('left');
                        loadPane('right');
                        onWorkspaceMutated?.();
                      } catch (err) {
                        onNotify(err instanceof Error ? err.message : 'Restore failed', 'error');
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Restore
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Dual or Single Pane Grid */}
      <div className={`grid gap-4 ${dualPane ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'}`}>
        {renderPane('left', leftPane)}
        {dualPane && renderPane('right', rightPane)}
      </div>

      {/* Honest Android Storage Boundary Note */}
      <div className="text-xs text-slate-500 flex items-center gap-2 pt-1">
        <ArrowLeftRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
        <span>
          Web workstation file operations are strictly confined to the server workspace root. Native Android SAF, SD Card, USB OTG, and Shizuku/root mounts are not accessible from a browser host.
        </span>
      </div>

      {/* Create File/Folder Modal */}
      {newItemModal && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setNewItemModal(null);
              setNewItemName('');
            }
          }}
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <form onSubmit={handleCreateSubmit} className="bg-panel border border-slate-700 rounded-xl p-5 w-full max-w-md space-y-4">
            <h3 className="text-base font-semibold text-slate-100">
              Create New {newItemModal.type === 'folder' ? 'Folder' : 'File'}
            </h3>
            <div className="space-y-1.5">
              <label htmlFor="new-entry-name" className="text-xs text-slate-400 block">
                Name
              </label>
              <input
                id="new-entry-name"
                autoFocus
                type="text"
                value={newItemName}
                onChange={(e) => setNewItemName(e.target.value)}
                placeholder={newItemModal.type === 'folder' ? 'my-module' : 'script.js'}
                className="w-full px-3 py-2 rounded-lg bg-canvas border border-slate-700 text-sm text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setNewItemModal(null);
                  setNewItemName('');
                }}
                className="px-3.5 py-2 rounded-lg text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-cyan-500 text-slate-950 hover:bg-cyan-400"
              >
                Create
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Rename Modal */}
      {renameTarget && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setRenameTarget(null);
          }}
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <form onSubmit={handleRenameSubmit} className="bg-panel border border-slate-700 rounded-xl p-5 w-full max-w-md space-y-4">
            <h3 className="text-base font-semibold text-slate-100">Rename "{renameTarget.entry.name}"</h3>
            <input
              autoFocus
              type="text"
              aria-label="New name"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-canvas border border-slate-700 text-sm text-slate-100 focus:outline-none focus:border-cyan-500"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="px-3.5 py-2 rounded-lg text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-cyan-500 text-slate-950 hover:bg-cyan-400"
              >
                Save Name
              </button>
            </div>
          </form>
        </div>
      )}

      {/* File Properties & Checksums Modal */}
      {properties && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setProperties(null);
          }}
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <div className="bg-panel border border-slate-700 rounded-xl p-5 w-full max-w-lg space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-100">File Properties &amp; Checksums</h3>
              <button
                type="button"
                onClick={() => setProperties(null)}
                className="text-xs text-slate-400 hover:text-slate-200"
              >
                Close
              </button>
            </div>
            <dl className="grid grid-cols-1 gap-2.5 text-xs">
              <div className="flex justify-between gap-4 border-b border-slate-800 pb-2">
                <dt className="text-slate-400">Path</dt>
                <dd className="font-mono text-slate-200 truncate">{properties.path}</dd>
              </div>
              <div className="flex justify-between gap-4 border-b border-slate-800 pb-2">
                <dt className="text-slate-400">Size / Encoding</dt>
                <dd className="font-mono text-slate-200">
                  {formatBytes(properties.size)} · {properties.encoding}
                  {properties.lineCount ? ` · ${properties.lineCount} lines` : ''}
                </dd>
              </div>
              <div className="flex justify-between gap-4 border-b border-slate-800 pb-2">
                <dt className="text-slate-400">Permissions</dt>
                <dd className="font-mono text-slate-200">{properties.permissions}</dd>
              </div>
              <div className="space-y-1 border-b border-slate-800 pb-2">
                <dt className="text-slate-400">SHA-256</dt>
                <dd className="font-mono text-[11px] text-cyan-300 break-all">{properties.sha256}</dd>
              </div>
              <div className="space-y-1">
                <dt className="text-slate-400">MD5</dt>
                <dd className="font-mono text-[11px] text-slate-300 break-all">{properties.md5}</dd>
              </div>
            </dl>
          </div>
        </div>
      )}
    </div>
  );
};
