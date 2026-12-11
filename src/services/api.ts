import type {
  AgentToolCallLog,
  ApkAnalysisReport,
  ArchiveInspection,
  CheckpointRecord,
  DetectedRuntime,
  ExecutionResult,
  FileEntry,
  FileProperties,
  GeminiModelStatus,
  ProjectAuditReport,
  ProjectIndexMap,
  RecycleBinEntry,
  StagedPatch,
  StorageBreakdown,
  TapToCodeTrace,
} from '../types/workstation';
import { localWorkstation } from './localWorkstation';

const API_BASE_STORAGE_KEY = 'ai_manager_api_base_url_v1';

let workstationMode: 'remote' | 'local' = 'remote';

export function getWorkstationMode(): 'remote' | 'local' {
  return workstationMode;
}

export function isAiStudioPreviewUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const host = new URL(trimmed).hostname.toLowerCase();
    return /^ais-(dev|pre)-.+\.run\.app$/i.test(host);
  } catch {
    return /ais-(dev|pre)-/i.test(trimmed);
  }
}

export function getApiBaseUrl(): string {
  try {
    const stored = localStorage.getItem(API_BASE_STORAGE_KEY)?.trim();
    if (stored) return stored.replace(/\/+$/, '');
  } catch {
    // Ignore storage errors
  }
  const envBase = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE_URL;
  return envBase ? envBase.trim().replace(/\/+$/, '') : '';
}

export function setApiBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (trimmed && !/^https?:\/\/[^/\s]+/i.test(trimmed)) {
    throw new Error('Enter a valid http:// or https:// server URL, or leave blank for on-device / same-origin mode.');
  }
  try {
    if (trimmed) {
      localStorage.setItem(API_BASE_STORAGE_KEY, trimmed);
    } else {
      localStorage.removeItem(API_BASE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
  workstationMode = 'remote';
  return trimmed;
}

export function resolveApiUrl(url: string): string {
  if (!url.startsWith('/api/')) return url;
  const base = getApiBaseUrl();
  return base ? `${base}${url}` : url;
}

export class ApiBackendUnavailableError extends Error {
  constructor(message = 'Backend server is not connected. Running in On-Device Standalone Mode.') {
    super(message);
    this.name = 'ApiBackendUnavailableError';
  }
}

export function isBackendUnavailableError(err: unknown): boolean {
  if (err instanceof ApiBackendUnavailableError) return true;
  if (err instanceof TypeError) return true; // Network / CORS fetch failure
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /failed to fetch|networkerror|load failed|not connected|backend server/i.test(msg);
}

export function isValidOverviewPayload(data: unknown): boolean {
  if (!data || typeof data !== 'object') return false;
  const obj = data as Record<string, unknown>;
  if (!obj.stats || typeof obj.stats !== 'object') return false;
  const stats = obj.stats as Record<string, unknown>;
  return typeof stats.projectCount === 'number' && Array.isArray(stats.projects);
}

export function isRemoteNotFoundError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /\b(404|enoent|not found|does not exist|no such file|session not found)\b/i.test(msg);
}

export interface ApkSummaryItem {
  path: string;
  name: string;
  size: number;
  modifiedAt: string;
}

export function mergeRemoteAndLocalApks(remote: ApkSummaryItem[], local: ApkSummaryItem[]): ApkSummaryItem[] {
  const byPath = new Map<string, ApkSummaryItem>();
  for (const item of local) {
    byPath.set(item.path, item);
  }
  for (const item of remote) {
    byPath.set(item.path, item);
  }
  return Array.from(byPath.values()).sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

export function mergeRemoteAndLocalFiles(
  remoteEntries: FileEntry[],
  localEntries: FileEntry[],
  opts: { sortBy?: string; sortDir?: string } = {},
): FileEntry[] {
  if (localEntries.length === 0) return remoteEntries;
  const byPath = new Map<string, FileEntry>();
  for (const entry of remoteEntries) {
    byPath.set(entry.path, entry);
  }
  let addedAny = false;
  for (const entry of localEntries) {
    if (!byPath.has(entry.path)) {
      byPath.set(entry.path, entry);
      addedAny = true;
    }
  }
  if (!addedAny) return remoteEntries;
  const merged = Array.from(byPath.values());
  const dir = opts.sortDir === 'desc' ? -1 : 1;
  merged.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    if (opts.sortBy === 'size') return (a.size - b.size) * dir;
    if (opts.sortBy === 'modified') return a.modifiedAt.localeCompare(b.modifiedAt) * dir;
    return a.name.localeCompare(b.name) * dir;
  });
  return merged;
}

export async function parseApiJsonResponse<T>(res: Response): Promise<T> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const rawText = await res.text();
  const trimmed = rawText.trim();

  let parsed: unknown = undefined;
  let parseFailed = false;
  if (trimmed.length > 0) {
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      parseFailed = true;
    }
  }

  const looksLikeHtml =
    contentType.includes('text/html') ||
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<!DOCTYPE') ||
    trimmed.startsWith('<html');

  if (!res.ok) {
    if (looksLikeHtml || res.status === 404 || res.status === 502 || res.status === 503) {
      if (looksLikeHtml) {
        throw new ApiBackendUnavailableError();
      }
    }
    const errMsg =
      parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `Request failed (${res.status})`;
    throw new Error(errMsg);
  }

  if (looksLikeHtml || parseFailed || trimmed.length === 0) {
    throw new ApiBackendUnavailableError();
  }

  return parsed as T;
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(resolveApiUrl(url), init);
  } catch (err) {
    const base = getApiBaseUrl();
    if (base && isAiStudioPreviewUrl(base)) {
      throw new ApiBackendUnavailableError(
        'AI Studio preview URLs (ais-pre-*.run.app / ais-dev-*.run.app) require a signed-in Google browser session and cannot be reached from an installed Android APK. Use On-Device Mode or a public Cloud Run deployment URL.',
      );
    }
    throw new ApiBackendUnavailableError(
      err instanceof Error && err.message
        ? `Unable to reach backend server (${err.message}).`
        : undefined,
    );
  }
  return parseApiJsonResponse<T>(res);
}

async function withLocalFallback<T>(remoteCall: () => Promise<T>, localCall: () => T | Promise<T>): Promise<T> {
  if (workstationMode === 'local') {
    return await localCall();
  }
  try {
    const result = await remoteCall();
    workstationMode = 'remote';
    return result;
  } catch (err) {
    if (isBackendUnavailableError(err)) {
      workstationMode = 'local';
      return await localCall();
    }
    throw err;
  }
}

/**
 * Like withLocalFallback, but if the remote backend is reachable yet does not have
 * a locally-cached file/APK (e.g. uploaded in On-Device Mode before connecting a backend),
 * transparently serves that single item from localWorkstation without taking the backend offline.
 */
async function withHybridItemFallback<T>(
  remoteCall: () => Promise<T>,
  localCall: () => T | Promise<T>,
  canServeLocally: () => boolean,
): Promise<T> {
  if (workstationMode === 'local') {
    return await localCall();
  }
  try {
    const result = await remoteCall();
    workstationMode = 'remote';
    return result;
  } catch (err) {
    if (isBackendUnavailableError(err)) {
      workstationMode = 'local';
      return await localCall();
    }
    if (isRemoteNotFoundError(err) && canServeLocally()) {
      return await localCall();
    }
    throw err;
  }
}

export interface UploadProgressInfo {
  loaded: number;
  total: number;
  percent: number;
}

const MAX_UPLOAD_SIZE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
const CHUNK_UPLOAD_THRESHOLD_BYTES = 4 * 1024 * 1024; // 4 MiB (always stays safely under Cloud Run's 32 MiB limit)

async function uploadViaChunks<T>(
  file: File,
  opts: { targetDir?: string; analyzeApk?: boolean; onProgress?: (progress: UploadProgressInfo) => void },
): Promise<T> {
  if (file.size > MAX_UPLOAD_SIZE_BYTES) {
    throw new Error('File exceeds the 2 GB maximum upload limit.');
  }
  const init = await apiJson<{ uploadId: string; chunkSize: number }>('/api/uploads/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filename: file.name,
      targetDir: opts.targetDir ?? 'projects',
      totalSize: file.size,
      analyzeApk: Boolean(opts.analyzeApk),
    }),
  });

  const chunkSize = Math.max(512 * 1024, Math.min(init.chunkSize || CHUNK_UPLOAD_THRESHOLD_BYTES, 8 * 1024 * 1024));
  let offset = 0;

  try {
    while (offset < file.size) {
      const end = Math.min(file.size, offset + chunkSize);
      const slice = file.slice(offset, end);
      const buf = await slice.arrayBuffer();
      await apiJson<{ uploadId: string; receivedBytes: number }>(
        `/api/uploads/chunk?uploadId=${encodeURIComponent(init.uploadId)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: buf,
        },
      );
      offset = end;
      opts.onProgress?.({
        loaded: offset,
        total: file.size,
        percent: file.size > 0 ? Math.min(100, Math.round((offset / file.size) * 100)) : 100,
      });
    }

    return await apiJson<T>('/api/uploads/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uploadId: init.uploadId }),
    });
  } catch (err) {
    void apiJson('/api/uploads/abort', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uploadId: init.uploadId }),
    }).catch(() => {});
    throw err;
  }
}

export async function testRemoteBackendConnection(rawUrl: string): Promise<{ ok: boolean; message: string }> {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    workstationMode = 'remote';
    return { ok: true, message: 'Cleared custom server URL. Using same-origin or On-Device Mode.' };
  }
  if (isAiStudioPreviewUrl(trimmed)) {
    return {
      ok: false,
      message:
        'AI Studio preview URLs (ais-pre / ais-dev) require Google browser cookies and cannot be called from an installed Android APK. Clear the URL to use On-Device Mode, or deploy to a public Cloud Run URL.',
    };
  }
  try {
    const res = await fetch(`${trimmed}/api/overview`);
    const data = await parseApiJsonResponse(res);
    if (!isValidOverviewPayload(data)) {
      return { ok: false, message: 'Server responded, but did not return a valid AI Manager API payload.' };
    }
    workstationMode = 'remote';
    return { ok: true, message: `Connected to ${trimmed}` };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Unable to reach remote server. Continuing in On-Device Mode.',
    };
  }
}

export const api = {
  getOverview: async () => {
    try {
      const data = await apiJson<{
        stats: {
          projectCount: number;
          projects: FileEntry[];
          apkCount: number;
          apks: { path: string; name: string; size: number; modifiedAt: string }[];
          checkpointCount: number;
          pendingPatches: number;
          auditCount: number;
          latestAudit: ProjectAuditReport | null;
        };
        storage: StorageBreakdown;
        runtimes: DetectedRuntime[];
        executionHistory: ExecutionResult[];
        activeModel: string;
        apiKeyConfigured: boolean;
      }>('/api/overview');
      if (!isValidOverviewPayload(data)) {
        throw new ApiBackendUnavailableError();
      }
      workstationMode = 'remote';
      const mergedApks = mergeRemoteAndLocalApks(data.stats.apks || [], localWorkstation.listApks().apks);
      return {
        ...data,
        stats: {
          ...data.stats,
          apks: mergedApks,
          apkCount: mergedApks.length,
        },
      };
    } catch (err) {
      if (isBackendUnavailableError(err)) {
        workstationMode = 'local';
        return localWorkstation.getOverview();
      }
      throw err;
    }
  },

  listFiles: (path = '', opts: { hidden?: boolean; sortBy?: string; sortDir?: string; filter?: string } = {}) => {
    const qs = new URLSearchParams({
      path,
      hidden: String(Boolean(opts.hidden)),
      sortBy: opts.sortBy ?? 'name',
      sortDir: opts.sortDir ?? 'asc',
    });
    if (opts.filter) qs.set('filter', opts.filter);
    return withLocalFallback(
      async () => {
        const remote = await apiJson<{ path: string; parentPath: string | null; entries: FileEntry[] }>(
          `/api/files/list?${qs}`,
        );
        try {
          const local = localWorkstation.listFiles(path, opts);
          return {
            ...remote,
            entries: mergeRemoteAndLocalFiles(remote.entries, local.entries, opts),
          };
        } catch {
          return remote;
        }
      },
      () => localWorkstation.listFiles(path, opts),
    );
  },

  readFile: (path: string) =>
    withLocalFallback(
      () =>
        apiJson<{ path: string; content: string; size: number; modifiedAt: string; lineEnding: 'LF' | 'CRLF'; isBinary: boolean }>(
          `/api/files/read?path=${encodeURIComponent(path)}`,
        ),
      () => localWorkstation.readFile(path),
    ),

  writeFile: (path: string, content: string) =>
    withLocalFallback(
      () =>
        apiJson<{ path: string; size: number; modifiedAt: string }>('/api/files/write', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, content }),
        }),
      () => localWorkstation.writeFile(path, content),
    ),

  createEntry: (parentPath: string, name: string, type: 'file' | 'folder', content = '') =>
    withLocalFallback(
      () =>
        apiJson<{ path: string }>('/api/files/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ parentPath, name, type, content }),
        }),
      () => localWorkstation.createEntry(parentPath, name, type, content),
    ),

  renameEntry: (path: string, newName: string) =>
    withLocalFallback(
      () =>
        apiJson<{ path: string }>('/api/files/rename', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, newName }),
        }),
      () => localWorkstation.renameEntry(path, newName),
    ),

  transferEntry: (sourcePath: string, destDir: string, mode: 'copy' | 'move') =>
    withLocalFallback(
      () =>
        apiJson<{ path: string }>('/api/files/transfer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sourcePath, destDir, mode }),
        }),
      () => localWorkstation.transferEntry(sourcePath, destDir, mode),
    ),

  deleteEntry: (path: string, permanent = false) =>
    withHybridItemFallback(
      async () => {
        const res = await apiJson<{ deleted: boolean; recycleEntry?: RecycleBinEntry }>('/api/files/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, permanent }),
        });
        // Keep local mirror in sync so deleted APKs/files do not resurrect
        if (localWorkstation.hasEntry(path)) {
          try {
            localWorkstation.deleteEntry(path, true);
          } catch {
            // ignore
          }
        }
        return res;
      },
      () => localWorkstation.deleteEntry(path, permanent),
      () => localWorkstation.hasEntry(path),
    ),

  getFileProperties: (path: string) =>
    withHybridItemFallback(
      () => apiJson<FileProperties>(`/api/files/properties?path=${encodeURIComponent(path)}`),
      () => localWorkstation.getFileProperties(path),
      () => localWorkstation.hasEntry(path),
    ),

  searchFiles: (q: string, path = '', content = true) =>
    withLocalFallback(
      () =>
        apiJson<{ matches: { path: string; name: string; isDirectory: boolean; matchLine?: number; snippet?: string }[] }>(
          `/api/files/search?q=${encodeURIComponent(q)}&path=${encodeURIComponent(path)}&content=${content}`,
        ),
      () => localWorkstation.searchFiles(q, path, content),
    ),

  readHex: (path: string, offset = 0, length = 512) =>
    withHybridItemFallback(
      () =>
        apiJson<{ path: string; totalSize: number; offset: number; length: number; bytes: number[] }>(
          `/api/files/hex?path=${encodeURIComponent(path)}&offset=${offset}&length=${length}`,
        ),
      () => localWorkstation.readHex(path, offset, length),
      () => localWorkstation.hasEntry(path),
    ),

  patchHex: (path: string, offset: number, bytes: number[]) =>
    withLocalFallback(
      () =>
        apiJson<{ path: string; totalSize: number }>('/api/files/hex/patch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, offset, bytes }),
        }),
      () => localWorkstation.patchHex(path, offset, bytes),
    ),

  compareFiles: (leftPath: string, rightPath: string) =>
    withLocalFallback(
      () =>
        apiJson<{ left: { path: string; content: string }; right: { path: string; content: string }; unifiedDiff: string }>(
          '/api/files/compare',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ leftPath, rightPath }),
          },
        ),
      () => localWorkstation.compareFiles(leftPath, rightPath),
    ),

  uploadFile: async (file: File, targetDir = 'projects', onProgress?: (progress: UploadProgressInfo) => void) =>
    withLocalFallback(
      async () => {
        if (file.size > MAX_UPLOAD_SIZE_BYTES) {
          throw new Error('File exceeds the 2 GB maximum upload limit.');
        }
        const isApkLike = /\.(apk|apks|xapk)$/i.test(file.name);
        let res: { path: string; size: number };
        if (file.size > CHUNK_UPLOAD_THRESHOLD_BYTES || isApkLike) {
          res = await uploadViaChunks<{ path: string; size: number }>(file, {
            targetDir,
            analyzeApk: false,
            onProgress,
          });
        } else {
          const form = new FormData();
          form.append('file', file);
          form.append('targetDir', targetDir);
          res = await apiJson<{ path: string; size: number }>('/api/files/upload', { method: 'POST', body: form });
          onProgress?.({ loaded: file.size, total: file.size, percent: 100 });
        }
        if (isApkLike) {
          await localWorkstation.mirrorUploadedApkFile(file, res.path).catch(() => {});
        }
        return res;
      },
      async () => {
        const res = await localWorkstation.uploadFile(file, targetDir);
        onProgress?.({ loaded: file.size, total: file.size, percent: 100 });
        return res;
      },
    ),

  listRecycleBin: () =>
    withLocalFallback(
      () => apiJson<{ entries: RecycleBinEntry[] }>('/api/recycle-bin'),
      () => localWorkstation.listRecycleBin(),
    ),

  restoreRecycleBin: (id: string) =>
    withLocalFallback(
      () =>
        apiJson<{ restoredPath: string }>('/api/recycle-bin/restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id }),
        }),
      () => localWorkstation.restoreRecycleBin(id),
    ),

  purgeRecycleBin: (id?: string) =>
    withLocalFallback(
      () =>
        apiJson<{ ok: boolean }>('/api/recycle-bin/purge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id }),
        }),
      () => localWorkstation.purgeRecycleBin(id),
    ),

  analyzeStorage: () =>
    withLocalFallback(
      () => apiJson<StorageBreakdown>('/api/storage/analyze'),
      () => localWorkstation.analyzeStorage(),
    ),

  // Checkpoints
  listCheckpoints: () =>
    withLocalFallback(
      () => apiJson<{ checkpoints: CheckpointRecord[] }>('/api/checkpoints'),
      () => localWorkstation.listCheckpoints(),
    ),
  createCheckpoint: (projectPath: string, label: string, description = '') =>
    withLocalFallback(
      () =>
        apiJson<{ checkpoint: CheckpointRecord }>('/api/checkpoints', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectPath, label, description }),
        }),
      () => localWorkstation.createCheckpoint(projectPath, label, description),
    ),
  rollbackCheckpoint: (checkpointId: string) =>
    withLocalFallback(
      () =>
        apiJson<{ checkpoint: CheckpointRecord }>('/api/checkpoints/rollback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ checkpointId }),
        }),
      () => localWorkstation.rollbackCheckpoint(checkpointId),
    ),

  // Archives
  getArchiveFormats: () =>
    withLocalFallback(
      () =>
        apiJson<{
          formats: { format: string; extensions: string[]; inspect: boolean; extract: boolean; create: boolean; edit: boolean; note: string }[];
        }>('/api/archives/formats'),
      () => localWorkstation.getArchiveFormats(),
    ),
  inspectArchive: (path: string) =>
    withHybridItemFallback(
      () => apiJson<ArchiveInspection>(`/api/archives/inspect?path=${encodeURIComponent(path)}`),
      () => localWorkstation.inspectArchive(path),
      () => localWorkstation.hasEntry(path),
    ),
  extractArchive: (archivePath: string, destDir: string) =>
    withHybridItemFallback(
      () =>
        apiJson<{ destination: string; extractedFiles: number; skippedUnsafe: number }>('/api/archives/extract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ archivePath, destDir }),
        }),
      () => localWorkstation.extractArchive(archivePath, destDir),
      () => localWorkstation.hasEntry(archivePath),
    ),
  createArchive: (sourcePaths: string[], outputPath: string, level: 0 | 1 | 6 | 9 = 6) =>
    withLocalFallback(
      () =>
        apiJson<{ archivePath: string; fileCount: number; size: number }>('/api/archives/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sourcePaths, outputPath, level }),
        }),
      () => localWorkstation.createArchive(sourcePaths, outputPath, level),
    ),

  // APK Workshop & Tap-to-Code (Hybrid local + remote so uploaded APKs never disappear on backend connect/reset)
  listApks: () =>
    withLocalFallback(
      async () => {
        const remote = await apiJson<{ apks: ApkSummaryItem[] }>('/api/apk/list');
        return {
          apks: mergeRemoteAndLocalApks(remote.apks || [], localWorkstation.listApks().apks),
        };
      },
      () => localWorkstation.listApks(),
    ),
  uploadApk: async (file: File, onProgress?: (progress: UploadProgressInfo) => void) =>
    withLocalFallback(
      async () => {
        if (file.size > MAX_UPLOAD_SIZE_BYTES) {
          throw new Error('APK exceeds the 2 GB maximum upload limit.');
        }
        const res = await uploadViaChunks<{ path: string; report: ApkAnalysisReport }>(file, {
          targetDir: 'apks',
          analyzeApk: true,
          onProgress,
        });
        await localWorkstation.mirrorUploadedApkFile(file, res.path).catch(() => {});
        return res;
      },
      async () => {
        const res = await localWorkstation.uploadApk(file);
        onProgress?.({ loaded: file.size, total: file.size, percent: 100 });
        return res;
      },
    ),
  analyzeApk: (apkPath: string) =>
    withHybridItemFallback(
      () =>
        apiJson<{ report: ApkAnalysisReport }>('/api/apk/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ apkPath }),
        }),
      () => localWorkstation.analyzeApk(apkPath),
      () => localWorkstation.hasEntry(apkPath),
    ),
  readApkEntry: (apkPath: string, entryPath: string) =>
    withHybridItemFallback(
      () =>
        apiJson<{
          entryPath: string;
          size: number;
          isBinary: boolean;
          decodedFromAxml: boolean;
          content: string;
        }>(`/api/apk/entry?apkPath=${encodeURIComponent(apkPath)}&entryPath=${encodeURIComponent(entryPath)}`),
      () => localWorkstation.readApkEntry(apkPath, entryPath),
      () => localWorkstation.hasEntry(apkPath),
    ),
  traceApkElement: (apkId: string, layoutFile: string, nodeId: string) =>
    withHybridItemFallback(
      () =>
        apiJson<{ trace: TapToCodeTrace }>('/api/apk/trace', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ apkId, layoutFile, nodeId }),
        }),
      () => localWorkstation.traceApkElement(apkId, layoutFile, nodeId),
      () => localWorkstation.hasAnalyzedApk(apkId),
    ),
  repackageApk: (
    apkId: string,
    modifications: { entryPath: string; content: string; encoding?: 'utf8' | 'axml' }[],
    signerAlias = 'aimanager-dev-key',
    resourceOverrides?: Record<string, string>,
  ) =>
    withHybridItemFallback(
      () =>
        apiJson<{
          outputPath: string;
          sha256: string;
          size: number;
          signedWith: string;
          originalPreserved: string;
          compiledEntries: string[];
          warnings: string[];
        }>('/api/apk/repackage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ apkId, modifications, signerAlias, resourceOverrides }),
        }),
      () => localWorkstation.repackageApk(apkId, modifications, signerAlias),
      () => localWorkstation.hasAnalyzedApk(apkId),
    ),

  // Execution & Build Center
  getRuntimes: (refresh = false) =>
    withLocalFallback(
      () => apiJson<{ runtimes: DetectedRuntime[]; history: ExecutionResult[] }>(`/api/runtimes?refresh=${refresh}`),
      () => localWorkstation.getRuntimes(),
    ),
  executeFile: (filePath: string) =>
    withLocalFallback(
      () =>
        apiJson<{ result: ExecutionResult }>('/api/execute/file', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filePath }),
        }),
      () => localWorkstation.executeFile(filePath),
    ),
  runTerminal: (command: string, cwd = '') =>
    withLocalFallback(
      () =>
        apiJson<{ result: ExecutionResult }>('/api/terminal/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command, cwd }),
        }),
      () => localWorkstation.runTerminal(command, cwd),
    ),
  inspectBuild: (path: string) =>
    withLocalFallback(
      () =>
        apiJson<{
          projectPath: string;
          detectedStack: string[];
          runnableFiles: string[];
          canPreviewWeb: boolean;
          entryHtml: string | null;
          availableRuntimes: DetectedRuntime[];
        }>(`/api/build/inspect?path=${encodeURIComponent(path)}`),
      () => localWorkstation.inspectBuild(path),
    ),

  // Gemini AI Agent, Audits & Patches (AI inference stays strictly server-side)
  checkGeminiStatus: (model?: string) =>
    apiJson<GeminiModelStatus>(model ? `/api/gemini/status?model=${encodeURIComponent(model)}` : '/api/gemini/status'),
  setGeminiModel: (model: string) =>
    apiJson<{ activeModel: string }>('/api/gemini/model', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
    }),
  chatWithAgent: (
    prompt: string,
    history: { role: 'user' | 'assistant'; content: string }[],
    activeContext: { activeFile?: string; activeProject?: string; activeApk?: string },
  ) =>
    apiJson<{
      reply: string;
      model: string;
      toolCalls: AgentToolCallLog[];
      stagedPatchIds: string[];
      workflowStages?: string[];
    }>('/api/gemini/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, history, activeContext }),
    }),
  getProjectIndex: (projectPath = 'projects', refresh = false) =>
    withLocalFallback(
      () =>
        apiJson<{ index: ProjectIndexMap }>(
          `/api/gemini/project-index?path=${encodeURIComponent(projectPath)}&refresh=${refresh}`,
        ),
      () => localWorkstation.getProjectIndex(projectPath),
    ),
  runAutoRepair: (filePath: string, errorContext?: string) =>
    apiJson<{
      execution: ExecutionResult;
      reply: string;
      model: string;
      toolCalls: AgentToolCallLog[];
      stagedPatchIds: string[];
      workflowStages?: string[];
    }>('/api/gemini/repair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath, errorContext }),
    }),
  runProjectAudit: (targetPath: string) =>
    apiJson<{ report: ProjectAuditReport }>('/api/gemini/audit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetPath }),
    }),
  listAudits: () =>
    withLocalFallback(
      () => apiJson<{ audits: ProjectAuditReport[] }>('/api/gemini/audits'),
      () => ({ audits: [] as ProjectAuditReport[] }),
    ),
  listPatches: () =>
    withLocalFallback(
      () => apiJson<{ patches: StagedPatch[] }>('/api/patches'),
      () => localWorkstation.listPatches(),
    ),
  stagePatch: (payload: {
    filePath: string;
    modifiedContent: string;
    title: string;
    explanation: string;
    source?: 'gemini-agent' | 'apk-studio' | 'manual';
  }) =>
    withLocalFallback(
      () =>
        apiJson<{ patch: StagedPatch }>('/api/patches/stage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
      () => localWorkstation.stagePatch(payload),
    ),
  resolvePatch: (id: string, action: 'apply' | 'reject' | 'revert', force = false) =>
    withLocalFallback(
      () =>
        apiJson<{ patch: StagedPatch; checkpointId?: string }>(`/api/patches/${encodeURIComponent(id)}/${action}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ force }),
        }),
      () => localWorkstation.resolvePatch(id, action, force),
    ),
};

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, i);
  return `${val >= 10 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
}
