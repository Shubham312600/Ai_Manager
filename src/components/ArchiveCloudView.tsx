import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Cloud,
  Download,
  FileArchive,
  FolderPlus,
  HardDrive,
  Network,
  PackageOpen,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import type { ArchiveInspection, FileEntry } from '../types/workstation';
import { api, formatBytes, getWorkstationMode, resolveApiUrl } from '../services/api';
import { localWorkstation } from '../services/localWorkstation';
import { openGoogleDrivePicker, type PickedDriveFile } from '../services/googleWorkspace';
import {
  backupWorkspaceToDriveVault,
  DRIVE_VAULT_FOLDER_NAME,
  getDriveVaultStatus,
  restoreWorkspaceFromDriveVault,
  type DriveVaultStatus,
} from '../services/driveStorageBackend';

interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
}

interface NetworkProfile {
  id: string;
  label: string;
  protocol: 'SFTP' | 'FTP' | 'SMB' | 'WebDAV' | 'S3';
  host: string;
  port: string;
  username: string;
}

interface ArchiveCloudViewProps {
  mode: 'archive' | 'drive' | 'network';
  initialArchivePath: string | null;
  userId?: string | null;
  accountEmail?: string | null;
  driveAccessToken: string | null;
  onConnectDrive: () => Promise<void>;
  onDisconnectDrive: () => void;
  onOpenInApk: (path: string) => void;
  onWorkspaceMutated: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

const NETWORK_PROFILES_KEY = 'ai_manager_network_profiles_v1';

export const ArchiveCloudView: React.FC<ArchiveCloudViewProps> = ({
  mode,
  initialArchivePath,
  userId,
  accountEmail,
  driveAccessToken,
  onConnectDrive,
  onDisconnectDrive,
  onOpenInApk,
  onWorkspaceMutated,
  onNotify,
}) => {
  // Archive Manager state
  const [formats, setFormats] = useState<
    { format: string; extensions: string[]; inspect: boolean; extract: boolean; create: boolean; edit: boolean; note: string }[]
  >([]);
  const [archiveCandidates, setArchiveCandidates] = useState<FileEntry[]>([]);
  const [selectedArchivePath, setSelectedArchivePath] = useState<string>(initialArchivePath || '');
  const [inspection, setInspection] = useState<ArchiveInspection | null>(null);
  const [loadingArchive, setLoadingArchive] = useState(false);
  const [extractDest, setExtractDest] = useState('projects/extracted');
  const [extracting, setExtracting] = useState(false);
  const [createSources, setCreateSources] = useState('');
  const [createOutput, setCreateOutput] = useState('');
  const [createLevel, setCreateLevel] = useState<0 | 1 | 6 | 9>(6);
  const [creatingArchive, setCreatingArchive] = useState(false);

  // Google Drive state
  const [driveFiles, setDriveFiles] = useState<DriveFileItem[]>([]);
  const [driveLoading, setDriveLoading] = useState(false);
  const [driveQuery, setDriveQuery] = useState('');
  const [newFolderName, setNewFolderName] = useState('');
  const [uploadWorkspacePath, setUploadWorkspacePath] = useState('');
  const [driveConnecting, setDriveConnecting] = useState(false);
  const [pendingDriveAction, setPendingDriveAction] = useState<
    | null
    | { type: 'delete'; file: DriveFileItem }
    | { type: 'createFolder'; name: string }
    | { type: 'upload'; workspacePath: string }
    | { type: 'vaultBackup' }
  >(null);
  const [executingDriveAction, setExecutingDriveAction] = useState(false);
  const [openingPicker, setOpeningPicker] = useState(false);
  const [pickedFiles, setPickedFiles] = useState<PickedDriveFile[]>([]);
  const [vaultStatus, setVaultStatus] = useState<DriveVaultStatus | null>(null);
  const [vaultLoading, setVaultLoading] = useState(false);
  const [vaultProgress, setVaultProgress] = useState<string | null>(null);
  const [restoringVault, setRestoringVault] = useState(false);

  // Network Storage state
  const [profiles, setProfiles] = useState<NetworkProfile[]>(() => {
    try {
      const saved = localStorage.getItem(NETWORK_PROFILES_KEY);
      return saved ? (JSON.parse(saved) as NetworkProfile[]) : [];
    } catch {
      return [];
    }
  });
  const [newProfile, setNewProfile] = useState<Omit<NetworkProfile, 'id'>>({
    label: '',
    protocol: 'SFTP',
    host: '',
    port: '22',
    username: '',
  });

  // Load Archive formats & workspace archive files
  const loadArchiveCatalog = useCallback(async () => {
    try {
      const [fmtRes, apkRes, archRes] = await Promise.all([
        api.getArchiveFormats(),
        api.listFiles('apks').catch(() => ({ entries: [] as FileEntry[] })),
        api.listFiles('archives').catch(() => ({ entries: [] as FileEntry[] })),
      ]);
      setFormats(fmtRes.formats);
      const combined = [...apkRes.entries, ...archRes.entries].filter((e) => !e.isDirectory);
      setArchiveCandidates(combined);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load archive catalog', 'error');
    }
  }, [onNotify]);

  const inspectArchivePath = useCallback(
    async (pathToInspect: string) => {
      if (!pathToInspect.trim()) return;
      setLoadingArchive(true);
      try {
        const result = await api.inspectArchive(pathToInspect.trim());
        setInspection(result);
      } catch (err) {
        setInspection(null);
        onNotify(err instanceof Error ? err.message : 'Failed to inspect archive', 'error');
      } finally {
        setLoadingArchive(false);
      }
    },
    [onNotify],
  );

  useEffect(() => {
    if (mode === 'archive') {
      void loadArchiveCatalog();
      const target = initialArchivePath || selectedArchivePath;
      if (target) {
        setSelectedArchivePath(target);
        void inspectArchivePath(target);
      }
    }
  }, [mode, initialArchivePath]); // eslint-disable-line react-hooks/exhaustive-deps

  // Google Drive REST v3 listing
  const fetchDriveFiles = useCallback(
    async (searchText = '') => {
      if (!driveAccessToken) return;
      setDriveLoading(true);
      try {
        const qParts = ['trashed = false'];
        if (searchText.trim()) {
          const escaped = searchText.trim().replace(/\\/g, '\\\\').replace(/'/g, "\\'");
          qParts.push(`name contains '${escaped}'`);
        }
        const params = new URLSearchParams({
          pageSize: '25',
          fields: 'files(id,name,mimeType,size,modifiedTime,webViewLink)',
          orderBy: 'modifiedTime desc',
          q: qParts.join(' and '),
        });
        const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
          headers: { Authorization: `Bearer ${driveAccessToken}` },
        });
        if (res.status === 401) {
          onDisconnectDrive();
          throw new Error('Google Drive session expired. Please reconnect Google Drive.');
        }
        if (!res.ok) {
          const errJson = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
          throw new Error(errJson.error?.message || `Google Drive API error (${res.status})`);
        }
        const data = (await res.json()) as { files?: DriveFileItem[] };
        setDriveFiles(data.files || []);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Failed to query Google Drive', 'error');
      } finally {
        setDriveLoading(false);
      }
    },
    [driveAccessToken, onDisconnectDrive, onNotify],
  );

  const loadVaultStatus = useCallback(async () => {
    if (!driveAccessToken) {
      setVaultStatus(null);
      return;
    }
    setVaultLoading(true);
    try {
      const status = await getDriveVaultStatus(driveAccessToken);
      setVaultStatus(status);
    } catch {
      // keep existing state if transient error
    } finally {
      setVaultLoading(false);
    }
  }, [driveAccessToken]);

  useEffect(() => {
    if (mode === 'drive' && driveAccessToken) {
      void fetchDriveFiles(driveQuery);
      void loadVaultStatus();
    } else if (!driveAccessToken) {
      setVaultStatus(null);
    }
  }, [mode, driveAccessToken]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!pendingDriveAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !executingDriveAction) {
        setPendingDriveAction(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingDriveAction, executingDriveAction]);

  const handleExtractArchive = async () => {
    if (!selectedArchivePath || !extractDest.trim()) return;
    setExtracting(true);
    try {
      const res = await api.extractArchive(selectedArchivePath, extractDest.trim());
      onNotify(`Extracted ${res.extractedFiles} files to ${res.destination} (${res.skippedUnsafe} unsafe entries blocked)`);
      onWorkspaceMutated();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Archive extraction failed', 'error');
    } finally {
      setExtracting(false);
    }
  };

  const handleCreateArchive = async (e: React.FormEvent) => {
    e.preventDefault();
    const sources = createSources
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (sources.length === 0 || !createOutput.trim()) {
      onNotify('Provide at least one source path and an output .zip path.', 'error');
      return;
    }
    setCreatingArchive(true);
    try {
      const res = await api.createArchive(sources, createOutput.trim(), createLevel);
      onNotify(`Created ${res.archivePath} (${res.fileCount} files, ${formatBytes(res.size)})`);
      setSelectedArchivePath(res.archivePath);
      await loadArchiveCatalog();
      await inspectArchivePath(res.archivePath);
      onWorkspaceMutated();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Archive creation failed', 'error');
    } finally {
      setCreatingArchive(false);
    }
  };

  const executeConfirmedDriveAction = async () => {
    if (!pendingDriveAction || !driveAccessToken) return;
    setExecutingDriveAction(true);
    try {
      if (pendingDriveAction.type === 'delete') {
        const res = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(pendingDriveAction.file.id)}`,
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${driveAccessToken}` },
          },
        );
        if (!res.ok) throw new Error(`Failed to delete file (${res.status})`);
        onNotify(`Deleted "${pendingDriveAction.file.name}" from Google Drive`);
      } else if (pendingDriveAction.type === 'createFolder') {
        const res = await fetch('https://www.googleapis.com/drive/v3/files', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${driveAccessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            name: pendingDriveAction.name,
            mimeType: 'application/vnd.google-apps.folder',
          }),
        });
        if (!res.ok) throw new Error(`Failed to create Drive folder (${res.status})`);
        setNewFolderName('');
        onNotify(`Created Drive folder "${pendingDriveAction.name}"`);
      } else if (pendingDriveAction.type === 'upload') {
        let fileBlob: Blob;
        if (getWorkstationMode() === 'local') {
          const bytes = await localWorkstation.readFileBytesAsync(pendingDriveAction.workspacePath);
          const safeCopy = new Uint8Array(bytes.byteLength);
          safeCopy.set(bytes);
          fileBlob = new Blob([safeCopy.buffer], { type: 'application/octet-stream' });
        } else {
          const downloadRes = await fetch(
            resolveApiUrl(`/api/files/download?path=${encodeURIComponent(pendingDriveAction.workspacePath)}`),
          );
          if (!downloadRes.ok) {
            const errBody = (await downloadRes.json().catch(() => ({}))) as { error?: string };
            throw new Error(errBody.error || `Failed to read local file (${downloadRes.status})`);
          }
          fileBlob = await downloadRes.blob();
        }
        const fileName = pendingDriveAction.workspacePath.split('/').pop() || 'workspace-file.bin';
        const formData = new FormData();
        formData.append(
          'metadata',
          new Blob([JSON.stringify({ name: fileName })], { type: 'application/json' }),
        );
        formData.append('file', fileBlob, fileName);
        const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${driveAccessToken}`,
          },
          body: formData,
        });
        if (!res.ok) throw new Error(`Drive upload failed (${res.status})`);
        onNotify(`Uploaded "${fileName}" to Google Drive`);
      } else if (pendingDriveAction.type === 'vaultBackup') {
        const result = await backupWorkspaceToDriveVault(driveAccessToken, {
          userId,
          accountHint: accountEmail ?? userId ?? null,
          onProgress: (stage) => setVaultProgress(stage),
        });
        setVaultProgress(null);
        await loadVaultStatus();
        const skippedNote =
          result.apkBinariesSkipped > 0 ? ` (${result.apkBinariesSkipped} >100 MB APK skipped)` : '';
        onNotify(
          `Drive Vault updated: ${result.fileCount} files, ${result.apkBinariesUploaded} APK binaries, ${result.apkSnapshotCount} reverse-engineering snapshots, and ${result.chatCount} chat messages saved${skippedNote}.`,
        );
      }
      setPendingDriveAction(null);
      await fetchDriveFiles(driveQuery);
    } catch (err) {
      setVaultProgress(null);
      onNotify(err instanceof Error ? err.message : 'Google Drive operation failed', 'error');
    } finally {
      setExecutingDriveAction(false);
    }
  };

  const handleRestoreFromDriveVault = async () => {
    if (!driveAccessToken) return;
    setRestoringVault(true);
    setVaultProgress('Starting restore from Google Drive Vault...');
    try {
      const res = await restoreWorkspaceFromDriveVault(driveAccessToken, {
        userId,
        onProgress: (stage) => setVaultProgress(stage),
      });
      onWorkspaceMutated();
      onNotify(
        `Restored from Drive Vault: ${res.restoredFiles} files, ${res.restoredApkBinaries} APK binaries, ${res.restoredApkSnapshots} APK analyses, and ${res.restoredChatMessages} chat messages.`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to restore from Google Drive Vault', 'error');
    } finally {
      setRestoringVault(false);
      setVaultProgress(null);
    }
  };

  const handleImportDriveFile = async (file: DriveFileItem) => {
    if (!driveAccessToken) return;
    try {
      const isGoogleDoc = file.mimeType.startsWith('application/vnd.google-apps.');
      const url = isGoogleDoc
        ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}/export?mimeType=text/plain`
        : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?alt=media`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${driveAccessToken}` },
      });
      if (!res.ok) throw new Error(`Failed to download file (${res.status})`);
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const isTextLike =
        isGoogleDoc ||
        /^text\//i.test(file.mimeType) ||
        /(json|xml|javascript|typescript|svg|x-sh|x-python)/i.test(file.mimeType) ||
        /\.(txt|md|json|xml|js|ts|tsx|jsx|css|html?|py|sh|ya?ml|toml|gradle|kt|java|c|cpp|h|rs|go|smali)$/i.test(safeName);

      if (isTextLike) {
        const text = await res.text();
        const targetPath = `projects/drive_imports/${safeName}${isGoogleDoc && !safeName.endsWith('.txt') ? '.txt' : ''}`;
        await api.writeFile(targetPath, text);
        onNotify(`Imported "${file.name}" into workspace at ${targetPath}`);
      } else {
        const blob = await res.blob();
        const destDir = /\.(apk|apks|xapk)$/i.test(safeName) ? 'apks' : 'projects/drive_imports';
        const uploadFileObj = new File([blob], safeName, { type: file.mimeType || 'application/octet-stream' });
        const uploaded = await api.uploadFile(uploadFileObj, destDir);
        onNotify(`Imported binary "${file.name}" into workspace at ${uploaded.path}`);
      }
      onWorkspaceMutated();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Drive import failed', 'error');
    }
  };

  const handleOpenGooglePicker = async () => {
    if (!driveAccessToken) return;
    setOpeningPicker(true);
    try {
      await openGoogleDrivePicker(driveAccessToken, (docs) => {
        setPickedFiles(docs);
        onNotify(`Selected ${docs.length} file${docs.length === 1 ? '' : 's'} with Google Picker`);
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to launch Google Picker', 'error');
    } finally {
      setOpeningPicker(false);
    }
  };

  const saveProfiles = (next: NetworkProfile[]) => {
    setProfiles(next);
    try {
      localStorage.setItem(NETWORK_PROFILES_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  };

  const handleAddNetworkProfile = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProfile.label.trim() || !newProfile.host.trim()) {
      onNotify('Enter a profile label and host address.', 'error');
      return;
    }
    const created: NetworkProfile = {
      ...newProfile,
      id: `net_${Date.now()}`,
      label: newProfile.label.trim(),
      host: newProfile.host.trim(),
      port: newProfile.port.trim() || '22',
      username: newProfile.username.trim(),
    };
    saveProfiles([created, ...profiles]);
    setNewProfile({ label: '', protocol: 'SFTP', host: '', port: '22', username: '' });
    onNotify(`Saved endpoint profile "${created.label}"`);
  };

  // =========================================================================
  // MODE 1: ARCHIVE MANAGER
  // =========================================================================
  if (mode === 'archive') {
    return (
      <div className="p-6 lg:p-8 space-y-6 max-w-7xl mx-auto">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h2 className="text-xl font-semibold text-slate-100 tracking-tight">Archive Manager</h2>
            <p className="text-sm text-slate-400 mt-1">
              Inspect, extract, and create ZIP/APK/JAR/TAR/GZIP archives with Zip-Slip and decompression-bomb safeguards (50 MB / 2,000 entries).
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadArchiveCatalog()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-700 bg-slate-900 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh Catalog
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left: Selector, Extract & Create */}
          <div className="lg:col-span-5 space-y-5">
            <div className="bg-slate-900/90 border border-slate-800 rounded-lg p-5 space-y-4">
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <FileArchive className="w-4 h-4 text-cyan-400" />
                Inspect Archive
              </h3>
              <div className="flex gap-2">
                <input
                  aria-label="Archive workspace path"
                  value={selectedArchivePath}
                  onChange={(e) => setSelectedArchivePath(e.target.value)}
                  placeholder="Path to workspace archive or APK"
                  className="flex-1 bg-slate-950 border border-slate-700 rounded px-3 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                />
                <button
                  type="button"
                  onClick={() => void inspectArchivePath(selectedArchivePath)}
                  disabled={loadingArchive}
                  className="px-3 py-1.5 rounded bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400 disabled:opacity-50 whitespace-nowrap"
                >
                  {loadingArchive ? 'Reading...' : 'Inspect'}
                </button>
              </div>

              {archiveCandidates.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] uppercase tracking-wider text-slate-500">Workspace Archives &amp; APKs</div>
                  <div className="divide-y divide-slate-800/80 border border-slate-800 rounded bg-slate-950/60 max-h-40 overflow-y-auto">
                    {archiveCandidates.map((entry) => (
                      <button
                        key={entry.path}
                        type="button"
                        onClick={() => {
                          setSelectedArchivePath(entry.path);
                          void inspectArchivePath(entry.path);
                        }}
                        className={`w-full text-left px-3 py-2 text-xs flex items-center justify-between gap-2 hover:bg-slate-800/60 ${
                          selectedArchivePath === entry.path ? 'bg-slate-800/80 text-cyan-300' : 'text-slate-200'
                        }`}
                      >
                        <span className="font-mono truncate">{entry.path}</span>
                        <span className="font-mono text-slate-500 shrink-0 tabular-nums">{formatBytes(entry.size)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Extract box */}
              <div className="border-t border-slate-800 pt-4 space-y-2">
                <label htmlFor="extract-dest" className="block text-xs font-medium text-slate-300">
                  Extract Safely To
                </label>
                <div className="flex gap-2">
                  <input
                    id="extract-dest"
                    value={extractDest}
                    onChange={(e) => setExtractDest(e.target.value)}
                    className="flex-1 bg-slate-950 border border-slate-700 rounded px-3 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                  />
                  <button
                    type="button"
                    disabled={extracting || !inspection}
                    onClick={() => void handleExtractArchive()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-cyan-500/40 bg-cyan-500/10 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-40 whitespace-nowrap"
                  >
                    <PackageOpen className="w-3.5 h-3.5" />
                    {extracting ? 'Extracting...' : 'Extract'}
                  </button>
                </div>
              </div>
            </div>

            {/* Create ZIP Archive */}
            <form onSubmit={(e) => void handleCreateArchive(e)} className="bg-slate-900/90 border border-slate-800 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <Archive className="w-4 h-4 text-cyan-400" />
                Create ZIP Archive
              </h3>
              <div>
                <label htmlFor="create-sources" className="block text-xs text-slate-400 mb-1">
                  Source Paths (comma-separated)
                </label>
                <input
                  id="create-sources"
                  value={createSources}
                  onChange={(e) => setCreateSources(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded px-3 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label htmlFor="create-output" className="block text-xs text-slate-400 mb-1">
                    Output Archive Path
                  </label>
                  <input
                    id="create-output"
                    value={createOutput}
                    onChange={(e) => setCreateOutput(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded px-3 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <div>
                  <label htmlFor="create-level" className="block text-xs text-slate-400 mb-1">
                    Level
                  </label>
                  <select
                    id="create-level"
                    value={createLevel}
                    onChange={(e) => setCreateLevel(Number(e.target.value) as 0 | 1 | 6 | 9)}
                    className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1.5 text-xs font-mono text-slate-100"
                  >
                    <option value={0}>0 (Store)</option>
                    <option value={1}>1 (Fast)</option>
                    <option value={6}>6 (Balanced)</option>
                    <option value={9}>9 (Max)</option>
                  </select>
                </div>
              </div>
              <button
                type="submit"
                disabled={creatingArchive}
                className="w-full py-2 rounded bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400 disabled:opacity-50"
              >
                {creatingArchive ? 'Compressing...' : 'Create ZIP Archive'}
              </button>
            </form>
          </div>

          {/* Right: Archive Contents & Format Support Matrix */}
          <div className="lg:col-span-7 space-y-5">
            <div className="bg-slate-900/90 border border-slate-800 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">
                    {inspection ? inspection.archivePath : 'Archive Contents'}
                  </h3>
                  {inspection && (
                    <div className="text-xs font-mono text-slate-400 mt-0.5 tabular-nums">
                      {inspection.format} · {inspection.entryCount} entries · {formatBytes(inspection.totalUncompressedBytes)} uncompressed
                    </div>
                  )}
                </div>
                {inspection && /\.(apk|apks|xapk)$/i.test(inspection.archivePath) && (
                  <button
                    type="button"
                    onClick={() => onOpenInApk(inspection.archivePath)}
                    className="px-3 py-1 rounded border border-cyan-500/40 bg-cyan-500/10 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20"
                  >
                    Open in APK Workshop
                  </button>
                )}
              </div>

              {inspection ? (
                <div className="space-y-3 p-4">
                  <div className="flex flex-wrap items-center gap-4 text-xs bg-slate-950 border border-slate-800 rounded px-3 py-2">
                    <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Integrity: {inspection.integrityValid ? 'Valid' : 'Warning'}
                    </span>
                    <span className="text-slate-400 font-mono">
                      Zip-Slip Blocked: {inspection.securityChecks.pathTraversalBlocked}
                    </span>
                    <span className={inspection.securityChecks.bombRisk ? 'text-rose-400 font-mono' : 'text-slate-400 font-mono'}>
                      Bomb Risk: {inspection.securityChecks.bombRisk ? 'Flagged' : 'Clear'}
                    </span>
                  </div>

                  <div className="overflow-x-auto max-h-80 overflow-y-auto border border-slate-800 rounded">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-950 text-slate-400 border-b border-slate-800 sticky top-0">
                        <tr>
                          <th className="py-2 px-3 font-medium">Entry Path</th>
                          <th className="py-2 px-3 font-medium text-right">Size</th>
                          <th className="py-2 px-3 font-medium text-right">Compressed</th>
                          <th className="py-2 px-3 font-medium text-right">Ratio</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70 font-mono">
                        {inspection.entries.map((entry) => (
                          <tr key={entry.path} className="hover:bg-slate-800/40">
                            <td className="py-2 px-3 text-slate-200 break-all">{entry.path}</td>
                            <td className="py-2 px-3 text-right text-slate-300 tabular-nums">{formatBytes(entry.size)}</td>
                            <td className="py-2 px-3 text-right text-slate-400 tabular-nums">
                              {formatBytes(entry.compressedSize)}
                            </td>
                            <td className="py-2 px-3 text-right text-slate-400 tabular-nums">{entry.compressionRatio}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <div className="p-8 text-center text-sm text-slate-500">
                  Select an archive or APK to inspect entries and verify security boundaries.
                </div>
              )}
            </div>

            {/* Honest Format Matrix */}
            <div className="bg-slate-900/90 border border-slate-800 rounded-lg p-5">
              <h3 className="text-sm font-semibold text-slate-100 mb-3">Archive Format Capabilities</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Format</th>
                      <th className="py-2 px-2 font-medium">Inspect</th>
                      <th className="py-2 px-2 font-medium">Extract</th>
                      <th className="py-2 px-2 font-medium">Create</th>
                      <th className="py-2 pl-2 font-medium">Implementation Note</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {formats.map((f) => (
                      <tr key={f.format}>
                        <td className="py-2 pr-3 font-mono text-slate-200 whitespace-nowrap">{f.format}</td>
                        <td className={`py-2 px-2 font-mono ${f.inspect ? 'text-emerald-400' : 'text-slate-500'}`}>
                          {f.inspect ? 'Yes' : 'No'}
                        </td>
                        <td className={`py-2 px-2 font-mono ${f.extract ? 'text-emerald-400' : 'text-slate-500'}`}>
                          {f.extract ? 'Yes' : 'No'}
                        </td>
                        <td className={`py-2 px-2 font-mono ${f.create ? 'text-emerald-400' : 'text-slate-500'}`}>
                          {f.create ? 'Yes' : 'No'}
                        </td>
                        <td className="py-2 pl-2 text-slate-400">{f.note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // MODE 2: GOOGLE DRIVE INTEGRATION
  // =========================================================================
  if (mode === 'drive') {
    return (
      <div className="p-6 lg:p-8 space-y-6 max-w-6xl mx-auto">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h2 className="text-xl font-semibold text-slate-100 tracking-tight">Google Drive Cloud Workspace</h2>
            <p className="text-sm text-slate-400 mt-1">
              Connect Google Drive explicitly to browse, import, upload, and organize cloud artifacts. Access tokens remain strictly in memory.
            </p>
          </div>
          {driveAccessToken && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={openingPicker}
                onClick={() => void handleOpenGooglePicker()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400 disabled:opacity-60"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                {openingPicker ? 'Opening Picker...' : 'Pick with Google Picker'}
              </button>
              <button
                type="button"
                onClick={() => void fetchDriveFiles(driveQuery)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-700 bg-slate-900 text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${driveLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
              <button
                type="button"
                onClick={onDisconnectDrive}
                className="px-3 py-1.5 rounded-md border border-rose-500/40 bg-rose-500/10 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
              >
                Disconnect Drive
              </button>
            </div>
          )}
        </div>

        {!driveAccessToken ? (
          <div className="bg-slate-900/90 border border-slate-800 rounded-lg p-8 max-w-xl mx-auto text-center space-y-5">
            <Cloud className="w-10 h-10 text-cyan-400 mx-auto" />
            <div className="space-y-1.5">
              <h3 className="text-base font-semibold text-slate-100">Authorize Google Drive &amp; Cross-Account Storage Vault</h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                Connect Google Drive to back up and restore your uploaded APKs, reverse-engineering reports, workspace files, bookmarks, and AI chat history across account/ID changes, plus browse Drive and Google Picker. Every Drive write requires explicit confirmation.
              </p>
            </div>
            <div className="flex justify-center">
              {/* Official Google Identity button styling */}
              <button
                type="button"
                disabled={driveConnecting}
                onClick={async () => {
                  setDriveConnecting(true);
                  try {
                    await onConnectDrive();
                  } finally {
                    setDriveConnecting(false);
                  }
                }}
                className="inline-flex items-center gap-3 px-4 py-2.5 rounded-[4px] bg-white text-[#1F1F1F] border border-[#747775] text-sm font-medium hover:bg-slate-100 transition-colors disabled:opacity-60"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M23.49 12.27c0-.79-.07-1.55-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.28v3.1A12 12 0 0 0 12 24Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.29a7.2 7.2 0 0 1 0-4.58v-3.1H1.28a12 12 0 0 0 0 10.78l4-3.1Z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.61l4 3.1c.95-2.84 3.6-4.95 6.72-4.95Z"
                  />
                </svg>
                {driveConnecting ? 'Authorizing Google Drive...' : 'Sign in with Google to Connect Drive'}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            {/* Cross-Account Google Drive Storage Backend (AI Manager Vault) */}
            <div className="bg-slate-900/90 border border-cyan-500/35 rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <HardDrive className="w-4 h-4 text-cyan-400" />
                    <h3 className="text-sm font-semibold text-slate-100">
                      Drive Storage Backend ({DRIVE_VAULT_FOLDER_NAME})
                    </h3>
                  </div>
                  <p className="text-xs text-slate-400 max-w-2xl">
                    Save your uploaded APKs (up to 100 MB each), reverse-engineering snapshots, workspace files, bookmarks, and AI chat history directly to your Google Drive so you can restore everything even if you switch login IDs or devices.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={executingDriveAction || restoringVault}
                    onClick={() => setPendingDriveAction({ type: 'vaultBackup' })}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400 disabled:opacity-50"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Backup Workspace &amp; APKs to Drive
                  </button>
                  <button
                    type="button"
                    disabled={executingDriveAction || restoringVault || !vaultStatus?.exists}
                    onClick={() => void handleRestoreFromDriveVault()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-cyan-500/40 bg-cyan-500/10 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-40"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {restoringVault ? 'Restoring Vault...' : 'Restore from Drive Vault'}
                  </button>
                  <button
                    type="button"
                    disabled={vaultLoading}
                    onClick={() => void loadVaultStatus()}
                    className="inline-flex items-center gap-1 px-2.5 py-2 rounded-md border border-slate-700 bg-slate-950 text-xs text-slate-300 hover:bg-slate-800"
                    title="Refresh Drive Vault status"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${vaultLoading ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              {vaultProgress && (
                <div className="text-xs font-mono text-cyan-300 bg-slate-950 border border-cyan-500/30 rounded px-3 py-2">
                  {vaultProgress}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
                <div className="bg-slate-950/70 border border-slate-800 rounded p-2.5">
                  <div className="text-[11px] text-slate-500">Vault Status</div>
                  <div className={`font-semibold mt-0.5 ${vaultStatus?.exists ? 'text-emerald-400' : 'text-slate-300'}`}>
                    {vaultLoading ? 'Checking...' : vaultStatus?.exists ? 'Synced in Drive' : 'No Backup Yet'}
                  </div>
                </div>
                <div className="bg-slate-950/70 border border-slate-800 rounded p-2.5">
                  <div className="text-[11px] text-slate-500">Saved Files</div>
                  <div className="font-mono font-semibold text-slate-100 mt-0.5 tabular-nums">
                    {vaultStatus?.fileCount ?? 0}
                  </div>
                </div>
                <div className="bg-slate-950/70 border border-slate-800 rounded p-2.5">
                  <div className="text-[11px] text-slate-500">Saved APKs</div>
                  <div className="font-mono font-semibold text-slate-100 mt-0.5 tabular-nums">
                    {vaultStatus?.apkBinaryCount ?? 0} bin / {vaultStatus?.apkCount ?? 0} total
                  </div>
                </div>
                <div className="bg-slate-950/70 border border-slate-800 rounded p-2.5">
                  <div className="text-[11px] text-slate-500">Chat Messages</div>
                  <div className="font-mono font-semibold text-slate-100 mt-0.5 tabular-nums">
                    {vaultStatus?.chatCount ?? 0}
                  </div>
                </div>
                <div className="bg-slate-950/70 border border-slate-800 rounded p-2.5">
                  <div className="text-[11px] text-slate-500">Last Backup</div>
                  <div className="font-mono text-slate-300 mt-0.5 truncate" title={vaultStatus?.backedUpAt ?? ''}>
                    {vaultStatus?.backedUpAt ? new Date(vaultStatus.backedUpAt).toLocaleString() : '—'}
                  </div>
                </div>
              </div>
            </div>
            {pickedFiles.length > 0 && (
              <div className="bg-slate-900/90 border border-cyan-500/40 rounded-lg p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-cyan-300">
                    Selected via Google Picker ({pickedFiles.length})
                  </div>
                  <button
                    type="button"
                    onClick={() => setPickedFiles([])}
                    className="text-[11px] text-slate-400 hover:text-slate-200"
                  >
                    Clear
                  </button>
                </div>
                <div className="divide-y divide-slate-800">
                  {pickedFiles.map((file) => (
                    <div key={file.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium text-slate-100 truncate">{file.name}</div>
                        <div className="text-[11px] font-mono text-slate-400 truncate">{file.mimeType}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          void handleImportDriveFile({
                            id: file.id,
                            name: file.name,
                            mimeType: file.mimeType,
                            size: file.sizeBytes ? String(file.sizeBytes) : undefined,
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-cyan-500/40 bg-cyan-500/10 text-cyan-300 hover:bg-cyan-500/20"
                      >
                        <Download className="w-3 h-3" />
                        Import to Workspace
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Drive Actions Bar */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void fetchDriveFiles(driveQuery);
                }}
                className="lg:col-span-4 flex gap-2"
              >
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    aria-label="Search Google Drive files"
                    value={driveQuery}
                    onChange={(e) => setDriveQuery(e.target.value)}
                    placeholder="Search Drive files..."
                    className="w-full bg-slate-900 border border-slate-700 rounded pl-8 pr-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <button
                  type="submit"
                  className="px-3 py-2 rounded border border-slate-700 bg-slate-900 text-xs font-medium text-slate-200 hover:bg-slate-800"
                >
                  Search
                </button>
              </form>

              <div className="lg:col-span-4 flex gap-2">
                <input
                  aria-label="New Google Drive folder name"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder="New Drive folder name"
                  className="flex-1 bg-slate-900 border border-slate-700 rounded px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                />
                <button
                  type="button"
                  disabled={!newFolderName.trim()}
                  onClick={() => setPendingDriveAction({ type: 'createFolder', name: newFolderName.trim() })}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded border border-cyan-500/40 bg-cyan-500/10 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-40 whitespace-nowrap"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  Create
                </button>
              </div>

              <div className="lg:col-span-4 flex gap-2">
                <input
                  aria-label="Workspace file path to upload"
                  value={uploadWorkspacePath}
                  onChange={(e) => setUploadWorkspacePath(e.target.value)}
                  placeholder="Workspace file path to upload"
                  className="flex-1 bg-slate-900 border border-slate-700 rounded px-3 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                />
                <button
                  type="button"
                  disabled={!uploadWorkspacePath.trim()}
                  onClick={() => setPendingDriveAction({ type: 'upload', workspacePath: uploadWorkspacePath.trim() })}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400 disabled:opacity-40 whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Upload
                </button>
              </div>
            </div>

            {/* Drive Files Table */}
            <div className="bg-slate-900/90 border border-slate-800 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-2.5 px-4 font-medium">Name</th>
                      <th className="py-2.5 px-4 font-medium">Type</th>
                      <th className="py-2.5 px-4 font-medium text-right">Size</th>
                      <th className="py-2.5 px-4 font-medium">Modified</th>
                      <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {driveFiles.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-slate-500">
                          {driveLoading ? 'Loading Google Drive files...' : 'No matching files in Google Drive.'}
                        </td>
                      </tr>
                    ) : (
                      driveFiles.map((file) => (
                        <tr key={file.id} className="hover:bg-slate-800/40">
                          <td className="py-2.5 px-4 font-medium text-slate-200">{file.name}</td>
                          <td className="py-2.5 px-4 font-mono text-slate-400">{file.mimeType}</td>
                          <td className="py-2.5 px-4 text-right font-mono text-slate-300 tabular-nums">
                            {file.size ? formatBytes(Number(file.size)) : '—'}
                          </td>
                          <td className="py-2.5 px-4 font-mono text-slate-500 tabular-nums">
                            {file.modifiedTime ? new Date(file.modifiedTime).toLocaleDateString() : '—'}
                          </td>
                          <td className="py-2.5 px-4 text-right">
                            <div className="inline-flex items-center gap-2">
                              {file.mimeType !== 'application/vnd.google-apps.folder' && (
                                <button
                                  type="button"
                                  onClick={() => void handleImportDriveFile(file)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300"
                                >
                                  <Download className="w-3 h-3" />
                                  Import
                                </button>
                              )}
                              <button
                                type="button"
                                aria-label={`Delete ${file.name} from Google Drive`}
                                onClick={() => setPendingDriveAction({ type: 'delete', file })}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20"
                              >
                                <Trash2 className="w-3 h-3" />
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* Mandatory Confirmation Modal for Google Drive mutations */}
        {pendingDriveAction && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="drive-confirm-title"
            onClick={(e) => {
              if (e.target === e.currentTarget && !executingDriveAction) setPendingDriveAction(null);
            }}
            className="fixed inset-0 z-50 bg-slate-950/80 flex items-center justify-center p-4"
          >
            <div className="bg-slate-900 border border-slate-700 rounded-lg max-w-md w-full p-5 space-y-4">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <h3 id="drive-confirm-title" className="text-sm font-semibold text-slate-100">
                    Confirm Google Drive Action
                  </h3>
                  <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                    {pendingDriveAction.type === 'delete' &&
                      `Permanently delete "${pendingDriveAction.file.name}" from your Google Drive account?`}
                    {pendingDriveAction.type === 'createFolder' &&
                      `Create a new folder named "${pendingDriveAction.name}" in your Google Drive root?`}
                    {pendingDriveAction.type === 'upload' &&
                      `Upload local workspace file "${pendingDriveAction.workspacePath}" to your Google Drive?`}
                    {pendingDriveAction.type === 'vaultBackup' &&
                      `Create or update the "${DRIVE_VAULT_FOLDER_NAME}" backup folder in your Google Drive with your current workspace files, uploaded APK binaries (up to 100 MB each), reverse-engineering snapshots, bookmarks, and AI chat history?`}
                  </p>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  disabled={executingDriveAction}
                  onClick={() => setPendingDriveAction(null)}
                  className="px-3 py-1.5 rounded border border-slate-700 text-xs font-medium text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={executingDriveAction}
                  onClick={() => void executeConfirmedDriveAction()}
                  className={`px-3 py-1.5 rounded text-xs font-semibold ${
                    pendingDriveAction.type === 'delete'
                      ? 'bg-rose-500 text-white hover:bg-rose-400'
                      : 'bg-cyan-500 text-slate-950 hover:bg-cyan-400'
                  } disabled:opacity-50`}
                >
                  {executingDriveAction ? 'Applying...' : 'Confirm Action'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // MODE 3: NETWORK STORAGE (HONEST PROTOCOL BOUNDARY)
  // =========================================================================
  const protocolSupport = [
    { protocol: 'FTP / FTPS', status: 'NOT IMPLEMENTED', reason: 'Requires raw outbound TCP socket relay outside browser sandbox' },
    { protocol: 'SFTP (SSH)', status: 'NOT IMPLEMENTED', reason: 'Requires native SSH key-agent & persistent daemon bridge' },
    { protocol: 'SMB / CIFS (LAN)', status: 'NOT IMPLEMENTED', reason: 'Local LAN broadcast / port 445 unreachable from hosted web runtime' },
    { protocol: 'WebDAV / S3', status: 'EXTERNAL RELAY REQUIRED', reason: 'Configure CORS-enabled endpoint or server-side credential vault' },
    { protocol: 'Google Drive API', status: 'AVAILABLE', reason: 'Fully integrated via OAuth in the Google Drive module' },
  ];

  return (
    <div className="p-6 lg:p-8 space-y-6 max-w-6xl mx-auto">
      <div className="border-b border-slate-800 pb-4">
        <h2 className="text-xl font-semibold text-slate-100 tracking-tight">Network &amp; Remote Storage Profiles</h2>
        <p className="text-sm text-slate-400 mt-1">
          Store remote endpoint definitions and inspect honest transport availability for this web workstation.
        </p>
      </div>

      {/* Honest Disclosure */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-lg p-5">
        <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2 mb-3">
          <Network className="w-4 h-4 text-cyan-400" />
          Protocol Capability Matrix
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-2 pr-4 font-medium">Protocol</th>
                <th className="py-2 px-4 font-medium">Status</th>
                <th className="py-2 pl-4 font-medium">Technical Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {protocolSupport.map((row) => (
                <tr key={row.protocol}>
                  <td className="py-2.5 pr-4 font-mono text-slate-200 whitespace-nowrap">{row.protocol}</td>
                  <td
                    className={`py-2.5 px-4 font-mono whitespace-nowrap ${
                      row.status === 'AVAILABLE' ? 'text-emerald-400' : 'text-amber-400'
                    }`}
                  >
                    {row.status}
                  </td>
                  <td className="py-2.5 pl-4 text-slate-400">{row.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Saved Connection Profiles (Configuration only, no fake mounts) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <form
          onSubmit={handleAddNetworkProfile}
          className="lg:col-span-5 bg-slate-900/90 border border-slate-800 rounded-lg p-5 space-y-3"
        >
          <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
            <Plus className="w-4 h-4 text-cyan-400" />
            Save Endpoint Profile
          </h3>
          <p className="text-xs text-slate-400">
            Save non-secret endpoint metadata locally. Never enter plaintext passwords here.
          </p>
          <div>
            <label htmlFor="net-label" className="block text-xs text-slate-400 mb-1">
              Profile Label
            </label>
            <input
              id="net-label"
              value={newProfile.label}
              onChange={(e) => setNewProfile((p) => ({ ...p, label: e.target.value }))}
              placeholder="Staging Artifact Server"
              className="w-full bg-slate-950 border border-slate-700 rounded px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor="net-proto" className="block text-xs text-slate-400 mb-1">
                Protocol
              </label>
              <select
                id="net-proto"
                value={newProfile.protocol}
                onChange={(e) => setNewProfile((p) => ({ ...p, protocol: e.target.value as NetworkProfile['protocol'] }))}
                className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100"
              >
                <option value="SFTP">SFTP</option>
                <option value="FTP">FTP</option>
                <option value="SMB">SMB</option>
                <option value="WebDAV">WebDAV</option>
                <option value="S3">S3</option>
              </select>
            </div>
            <div>
              <label htmlFor="net-port" className="block text-xs text-slate-400 mb-1">
                Port
              </label>
              <input
                id="net-port"
                value={newProfile.port}
                onChange={(e) => setNewProfile((p) => ({ ...p, port: e.target.value }))}
                className="w-full bg-slate-950 border border-slate-700 rounded px-3 py-1.5 text-xs font-mono text-slate-100"
              />
            </div>
          </div>
          <div>
            <label htmlFor="net-host" className="block text-xs text-slate-400 mb-1">
              Host / Endpoint URL
            </label>
            <input
              id="net-host"
              value={newProfile.host}
              onChange={(e) => setNewProfile((p) => ({ ...p, host: e.target.value }))}
              placeholder="Hostname or endpoint URL"
              className="w-full bg-slate-950 border border-slate-700 rounded px-3 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>
          <div>
            <label htmlFor="net-user" className="block text-xs text-slate-400 mb-1">
              Username (optional)
            </label>
            <input
              id="net-user"
              value={newProfile.username}
              onChange={(e) => setNewProfile((p) => ({ ...p, username: e.target.value }))}
              placeholder="Username"
              className="w-full bg-slate-950 border border-slate-700 rounded px-3 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>
          <button
            type="submit"
            className="w-full py-2 rounded bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400"
          >
            Save Endpoint Profile
          </button>
        </form>

        <div className="lg:col-span-7 bg-slate-900/90 border border-slate-800 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2 mb-3">
            <HardDrive className="w-4 h-4 text-cyan-400" />
            Saved Profiles ({profiles.length})
          </h3>
          {profiles.length === 0 ? (
            <p className="text-xs text-slate-500">
              No remote endpoint profiles saved yet. Add one on the left to record target server metadata for future relay bridging.
            </p>
          ) : (
            <div className="divide-y divide-slate-800">
              {profiles.map((p) => (
                <div key={p.id} className="py-3 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium text-slate-100">{p.label}</div>
                    <div className="text-xs font-mono text-slate-400">
                      {p.protocol}://{p.username ? `${p.username}@` : ''}
                      {p.host}:{p.port}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-[11px] font-mono text-amber-400">RELAY REQUIRED</span>
                    <button
                      type="button"
                      aria-label={`Remove profile ${p.label}`}
                      onClick={() => saveProfiles(profiles.filter((x) => x.id !== p.id))}
                      className="p-1.5 rounded text-slate-400 hover:text-rose-400 hover:bg-slate-800"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
