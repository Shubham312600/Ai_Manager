import type {
  AgentClientAction,
  AgentToolCallLog,
  ApkAnalysisReport,
  ArchiveInspection,
  CheckpointRecord,
  DestinationId,
  DetectedRuntime,
  ExecutionResult,
  FileEntry,
  FileProperties,
  GeminiModelStatus,
  GitHubRepoContentItem,
  GitHubRepoSummary,
  GitHubStatusResponse,
  ProjectAuditReport,
  ProjectIndexMap,
  RecycleBinEntry,
  StagedPatch,
  StorageBreakdown,
  TapToCodeTrace,
} from '../types/workstation';
import { localWorkstation } from './localWorkstation';
import {
  deleteCloudApkRecord,
  deleteCloudWorkspaceFile,
  fetchCloudApkRecords,
  fetchCloudWorkspaceFiles,
  saveCloudApkRecord,
  saveCloudWorkspaceFile,
} from './firebaseClient';
import type { CompactApkAiSnapshot } from '../utils/cloudSyncHelpers';
import {
  buildLocalApkAuditReport,
  runOnDeviceApkReverseEngineer,
  tryRunLocalAppControlOrRecall,
  type LocalReverseEngineerResult,
} from '../utils/localApkReverseEngineer';

const API_BASE_STORAGE_KEY = 'ai_manager_api_base_url_v1';

let workstationMode: 'remote' | 'local' = 'remote';
let cloudSyncUid: string | null = null;

export function setCloudSyncUserId(uid: string | null): void {
  cloudSyncUid = uid;
}

export function getCloudSyncUserId(): string | null {
  return cloudSyncUid;
}

function isApkPath(p: string): boolean {
  return /\.(apk|apks|xapk)$/i.test(p);
}

async function persistFileToCloudIfSignedIn(input: {
  path: string;
  isDirectory?: boolean;
  isBinary?: boolean;
  size?: number;
  content?: string;
  encoding?: 'utf8' | 'base64' | 'metadata-only';
}): Promise<void> {
  const uid = cloudSyncUid;
  if (!uid || !input.path) return;
  try {
    await saveCloudWorkspaceFile(uid, input);
  } catch (err) {
    console.warn('Cloud workspace file sync skipped:', err instanceof Error ? err.message : err);
  }
}

async function persistApkToCloudIfSignedIn(report: ApkAnalysisReport): Promise<void> {
  const uid = cloudSyncUid;
  if (!uid || !report?.originalPath) return;
  try {
    await saveCloudApkRecord(uid, report);
  } catch (err) {
    console.warn('Cloud APK record sync skipped:', err instanceof Error ? err.message : err);
  }
}

async function deleteFileFromCloudIfSignedIn(relPath: string): Promise<void> {
  const uid = cloudSyncUid;
  if (!uid || !relPath) return;
  try {
    await deleteCloudWorkspaceFile(uid, relPath);
    if (isApkPath(relPath)) {
      await deleteCloudApkRecord(uid, relPath);
    }
  } catch (err) {
    console.warn('Cloud file delete sync skipped:', err instanceof Error ? err.message : err);
  }
}

export async function syncCloudWorkspaceOnSignIn(uid: string): Promise<{
  restoredFiles: number;
  restoredApks: number;
  uploadedFiles: number;
}> {
  setCloudSyncUserId(uid);
  const [cloudFiles, cloudApks] = await Promise.all([
    fetchCloudWorkspaceFiles(uid).catch(() => []),
    fetchCloudApkRecords(uid).catch(() => []),
  ]);

  const { restoredFiles, restoredApks } = localWorkstation.hydrateFromCloud(cloudFiles, cloudApks);

  // If remote backend is online, ensure restored text files are also readable on the server
  if (workstationMode === 'remote') {
    const textFiles = cloudFiles.filter((f) => !f.isDirectory && !f.isBinary && f.encoding === 'utf8' && f.content.length > 0);
    await Promise.all(
      textFiles.slice(0, 40).map(async (f) => {
        try {
          // Only write if missing on server so we don't clobber active server edits
          const check = await fetch(resolveApiUrl(`/api/files/read?path=${encodeURIComponent(f.path)}`));
          if (check.status === 404) {
            await fetch(resolveApiUrl('/api/files/write'), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ path: f.path, content: f.content }),
            });
          }
        } catch {
          // Non-fatal; local mirror still serves the file via hybrid fallback
        }
      }),
    );
  }

  // Push any local-only uploaded/created files & analyzed APKs up to the signed-in user's cloud account
  const cloudFilePaths = new Set(cloudFiles.map((f) => f.path));
  const localExportables = localWorkstation.getExportableFilesForCloud();
  let uploadedFiles = 0;
  for (const item of localExportables.slice(0, 50)) {
    if (!cloudFilePaths.has(item.path)) {
      await saveCloudWorkspaceFile(uid, item).catch(() => {});
      uploadedFiles++;
    }
  }

  const cloudApkPaths = new Set(cloudApks.map((a) => a.path));
  for (const snap of localWorkstation.getAllApkSnapshots().slice(0, 10)) {
    if (!cloudApkPaths.has(snap.originalPath)) {
      const syntheticReport: ApkAnalysisReport = {
        id: snap.id,
        fileName: snap.fileName,
        originalPath: snap.originalPath,
        workingCopyPath: snap.originalPath,
        fileSize: snap.fileSize,
        sha256: snap.sha256,
        analyzedAt: snap.analyzedAt,
        manifest: snap.manifest,
        entries: snap.entries.map((e) => ({
          path: e.path,
          name: e.path.split('/').pop() || e.path,
          isDirectory: e.isDirectory,
          size: e.size,
          compressedSize: e.size,
          compressionRatio: 0,
        })),
        architectures: snap.architectures,
        nativeLibraries: snap.nativeLibraries,
        dexFiles: snap.dexFiles,
        resources: snap.resources,
        layouts: snap.layouts.map((l) => ({
          ...l,
          rootNode: {
            id: 'node_0',
            viewClass: 'Root',
            resourceId: null,
            resourceIdHex: null,
            text: null,
            hint: null,
            contentDescription: null,
            onClick: null,
            layoutWidth: 'match_parent',
            layoutHeight: 'match_parent',
            bounds: { x: 0, y: 0, w: 320, h: 560 },
            attributes: {},
            children: [],
          },
        })),
        certificate: snap.certificate,
        limitations: snap.limitations,
        obfuscationDetected: snap.obfuscationDetected,
      };
      await saveCloudApkRecord(uid, syntheticReport).catch(() => {});
    }
  }

  return { restoredFiles, restoredApks, uploadedFiles };
}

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

const clientGeminiStatusCache = new Map<string, { status: GeminiModelStatus; expiresAt: number }>();

export function clearGeminiStatusCache(): void {
  clientGeminiStatusCache.clear();
}

export function normalizeApiBaseUrl(rawUrl: string): string {
  let cleaned = rawUrl.trim().replace(/\s+/g, '');
  if (!cleaned) return '';

  // Reject explicit non-HTTP(S) protocols (e.g. ftp://, file://, javascript:)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(cleaned) && !/^https?:\/\//i.test(cleaned)) {
    throw new Error('Server URL must use http:// or https://.');
  }
  if (/^(javascript|data|file):/i.test(cleaned)) {
    throw new Error('Server URL must use http:// or https://.');
  }

  // Auto-prepend scheme when user pastes a bare host like "my-app.run.app" or "192.168.1.5:3000"
  if (!/^https?:\/\//i.test(cleaned)) {
    const isLocalHost =
      /^(localhost|127\.0\.0\.1|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+)(:\d+)?(\/|$)/i.test(
        cleaned,
      );
    cleaned = `${isLocalHost ? 'http' : 'https'}://${cleaned}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error('Enter a valid server URL (for example https://your-service.run.app), or leave blank for On-Device Mode.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Server URL must use http:// or https://.');
  }

  // Strip accidental /api/... suffix if user pasted an endpoint path instead of base origin
  const cleanPath = parsed.pathname.replace(/\/api(\/.*)?$/i, '').replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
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
  const normalized = normalizeApiBaseUrl(rawUrl);
  try {
    if (normalized) {
      localStorage.setItem(API_BASE_STORAGE_KEY, normalized);
    } else {
      localStorage.removeItem(API_BASE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
  clearGeminiStatusCache();
  workstationMode = 'remote';
  return normalized;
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

export class ApiHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'ApiHttpError';
  }
}

export function isBackendUnavailableError(err: unknown): boolean {
  if (err instanceof ApiBackendUnavailableError) return true;
  // A server response proves that an HTTP endpoint was reached. In particular,
  // auth and authorization denials must never switch a protected call to local mode.
  if (err instanceof ApiHttpError) return false;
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
    const errMsg =
      parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `Request failed (${res.status})`;
    throw new ApiHttpError(errMsg, res.status);
  }

  if (looksLikeHtml || parseFailed || trimmed.length === 0) {
    throw new ApiBackendUnavailableError();
  }

  return parsed as T;
}

async function fetchWithTimeout(input: string, init?: RequestInit, timeoutMs?: number): Promise<Response> {
  if (!timeoutMs || timeoutMs <= 0) {
    return fetch(input, init);
  }
  const controller = new AbortController();
  const externalSignal = init?.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (err) {
    if (controller.signal.aborted && !externalSignal?.aborted) {
      throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function apiJson<T>(url: string, init?: RequestInit, timeoutMs?: number): Promise<T> {
  let res: Response;
  try {
    res = await fetchWithTimeout(
      resolveApiUrl(url),
      {
        credentials: 'include',
        ...init,
      },
      timeoutMs,
    );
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

export async function testRemoteBackendConnection(
  rawUrl: string,
): Promise<{ ok: boolean; normalizedUrl: string; message: string }> {
  let normalized = '';
  try {
    normalized = normalizeApiBaseUrl(rawUrl);
  } catch (err) {
    return {
      ok: false,
      normalizedUrl: rawUrl.trim(),
      message: err instanceof Error ? err.message : 'Invalid server URL.',
    };
  }

  if (!normalized) {
    workstationMode = 'remote';
    return { ok: true, normalizedUrl: '', message: 'Cleared custom server URL. Using same-origin or On-Device Mode.' };
  }
  if (isAiStudioPreviewUrl(normalized)) {
    return {
      ok: false,
      normalizedUrl: normalized,
      message:
        'AI Studio preview URLs (ais-pre / ais-dev) require Google browser cookies and cannot be called from an installed Android APK. Clear the URL to use On-Device Mode, or deploy to a public Cloud Run URL.',
    };
  }
  try {
    const res = await fetchWithTimeout(`${normalized}/api/overview`, { cache: 'no-store' }, 10_000);
    const data = await parseApiJsonResponse(res);
    if (!isValidOverviewPayload(data)) {
      return {
        ok: false,
        normalizedUrl: normalized,
        message: 'Server responded, but did not return a valid AI Manager API payload.',
      };
    }
    workstationMode = 'remote';
    return { ok: true, normalizedUrl: normalized, message: `Connected to ${normalized}` };
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Unable to reach remote server';
    return {
      ok: false,
      normalizedUrl: normalized,
      message: /timed out/i.test(detail)
        ? `Connection to ${normalized} timed out after 10s. Verify the server is running and publicly reachable.`
        : `Could not reach ${normalized}: ${detail}. Staying in On-Device Mode.`,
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
      }>('/api/overview', undefined, 10_000);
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
    withHybridItemFallback(
      () =>
        apiJson<{ path: string; content: string; size: number; modifiedAt: string; lineEnding: 'LF' | 'CRLF'; isBinary: boolean }>(
          `/api/files/read?path=${encodeURIComponent(path)}`,
        ),
      () => localWorkstation.readFile(path),
      () => localWorkstation.hasEntry(path),
    ),

  writeFile: async (path: string, content: string) => {
    const res = await withLocalFallback(
      async () => {
        const remote = await apiJson<{ path: string; size: number; modifiedAt: string }>('/api/files/write', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, content }),
        });
        try {
          localWorkstation.writeFile(remote.path, content);
        } catch {
          // ignore local mirror quota errors
        }
        return remote;
      },
      () => localWorkstation.writeFile(path, content),
    );
    void persistFileToCloudIfSignedIn({
      path: res.path,
      isDirectory: false,
      isBinary: false,
      size: res.size,
      content,
      encoding: 'utf8',
    });
    return res;
  },

  createEntry: async (parentPath: string, name: string, type: 'file' | 'folder', content = '') => {
    const res = await withLocalFallback(
      async () => {
        const remote = await apiJson<{ path: string }>('/api/files/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ parentPath, name, type, content }),
        });
        try {
          if (!localWorkstation.hasEntry(remote.path)) {
            localWorkstation.createEntry(parentPath, name, type, content);
          }
        } catch {
          // ignore if already mirrored
        }
        return remote;
      },
      () => localWorkstation.createEntry(parentPath, name, type, content),
    );
    void persistFileToCloudIfSignedIn({
      path: res.path,
      isDirectory: type === 'folder',
      isBinary: false,
      size: type === 'folder' ? 0 : content.length,
      content: type === 'folder' ? '' : content,
      encoding: type === 'folder' ? 'metadata-only' : 'utf8',
    });
    return res;
  },

  renameEntry: async (path: string, newName: string) => {
    const res = await withHybridItemFallback(
      async () => {
        const remote = await apiJson<{ path: string }>('/api/files/rename', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, newName }),
        });
        if (localWorkstation.hasEntry(path)) {
          try {
            localWorkstation.renameEntry(path, newName);
          } catch {
            // ignore
          }
        }
        return remote;
      },
      () => localWorkstation.renameEntry(path, newName),
      () => localWorkstation.hasEntry(path),
    );
    void deleteFileFromCloudIfSignedIn(path);
    if (localWorkstation.hasEntry(res.path)) {
      const exported = localWorkstation.getExportableFilesForCloud().find((f) => f.path === res.path);
      if (exported) void persistFileToCloudIfSignedIn(exported);
    }
    return res;
  },

  transferEntry: async (sourcePath: string, destDir: string, mode: 'copy' | 'move') => {
    const res = await withHybridItemFallback(
      async () => {
        const remote = await apiJson<{ path: string }>('/api/files/transfer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sourcePath, destDir, mode }),
        });
        if (localWorkstation.hasEntry(sourcePath)) {
          try {
            localWorkstation.transferEntry(sourcePath, destDir, mode);
          } catch {
            // ignore
          }
        }
        return remote;
      },
      () => localWorkstation.transferEntry(sourcePath, destDir, mode),
      () => localWorkstation.hasEntry(sourcePath),
    );
    if (mode === 'move') {
      void deleteFileFromCloudIfSignedIn(sourcePath);
    }
    if (localWorkstation.hasEntry(res.path)) {
      const exported = localWorkstation.getExportableFilesForCloud().find((f) => f.path === res.path);
      if (exported) void persistFileToCloudIfSignedIn(exported);
    }
    return res;
  },

  deleteEntry: async (path: string, permanent = false) => {
    const res = await withHybridItemFallback(
      async () => {
        const remote = await apiJson<{ deleted: boolean; recycleEntry?: RecycleBinEntry }>('/api/files/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, permanent }),
        });
        if (localWorkstation.hasEntry(path)) {
          try {
            localWorkstation.deleteEntry(path, true);
          } catch {
            // ignore
          }
        }
        return remote;
      },
      () => localWorkstation.deleteEntry(path, permanent),
      () => localWorkstation.hasEntry(path),
    );
    void deleteFileFromCloudIfSignedIn(path);
    return res;
  },

  getFileProperties: (path: string) =>
    withHybridItemFallback(
      () => apiJson<FileProperties>(`/api/files/properties?path=${encodeURIComponent(path)}`),
      () => localWorkstation.getFileProperties(path),
      () => localWorkstation.hasEntry(path),
    ),

  searchFiles: (q: string, path = '', content = true) =>
    withLocalFallback(
      async () => {
        const remote = await apiJson<{
          matches: { path: string; name: string; isDirectory: boolean; matchLine?: number; snippet?: string }[];
        }>(`/api/files/search?q=${encodeURIComponent(q)}&path=${encodeURIComponent(path)}&content=${content}`);
        try {
          const local = localWorkstation.searchFiles(q, path, content);
          const seen = new Set(remote.matches.map((m) => `${m.path}:${m.matchLine ?? 0}`));
          const merged = [...remote.matches];
          for (const m of local.matches) {
            const key = `${m.path}:${m.matchLine ?? 0}`;
            if (!seen.has(key)) {
              seen.add(key);
              merged.push(m);
            }
          }
          return { matches: merged.slice(0, 120) };
        } catch {
          return remote;
        }
      },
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
    withHybridItemFallback(
      async () => {
        const remote = await apiJson<{ path: string; totalSize: number }>('/api/files/hex/patch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, offset, bytes }),
        });
        if (localWorkstation.hasEntry(path)) {
          await localWorkstation.patchHex(path, offset, bytes).catch(() => {});
        }
        return remote;
      },
      () => localWorkstation.patchHex(path, offset, bytes),
      () => localWorkstation.hasEntry(path),
    ),

  compareFiles: (leftPath: string, rightPath: string) =>
    withHybridItemFallback(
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
      () => localWorkstation.hasEntry(leftPath) && localWorkstation.hasEntry(rightPath),
    ),

  uploadFile: async (file: File, targetDir = 'projects', onProgress?: (progress: UploadProgressInfo) => void) => {
    const res = await withLocalFallback(
      async () => {
        if (file.size > MAX_UPLOAD_SIZE_BYTES) {
          throw new Error('File exceeds the 2 GB maximum upload limit.');
        }
        const isApkLike = isApkPath(file.name);
        let uploaded: { path: string; size: number };
        if (file.size > CHUNK_UPLOAD_THRESHOLD_BYTES || isApkLike) {
          uploaded = await uploadViaChunks<{ path: string; size: number }>(file, {
            targetDir,
            analyzeApk: false,
            onProgress,
          });
        } else {
          const form = new FormData();
          form.append('file', file);
          form.append('targetDir', targetDir);
          uploaded = await apiJson<{ path: string; size: number }>('/api/files/upload', { method: 'POST', body: form });
          onProgress?.({ loaded: file.size, total: file.size, percent: 100 });
        }
        // Always mirror EVERY uploaded file locally so it never disappears on backend toggle/restart
        await localWorkstation.mirrorUploadedFile(file, uploaded.path).catch(() => {});
        return uploaded;
      },
      async () => {
        const uploaded = await localWorkstation.uploadFile(file, targetDir);
        onProgress?.({ loaded: file.size, total: file.size, percent: 100 });
        return uploaded;
      },
    );

    // Automatically save uploaded file to the signed-in user's Firestore account
    const exported = localWorkstation.getExportableFilesForCloud().find((f) => f.path === res.path);
    if (exported) {
      void persistFileToCloudIfSignedIn(exported);
    } else {
      void persistFileToCloudIfSignedIn({
        path: res.path,
        isDirectory: false,
        isBinary: true,
        size: res.size,
        content: '',
        encoding: 'metadata-only',
      });
    }
    return res;
  },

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
  uploadApk: async (file: File, onProgress?: (progress: UploadProgressInfo) => void) => {
    const res = await withLocalFallback(
      async () => {
        if (file.size > MAX_UPLOAD_SIZE_BYTES) {
          throw new Error('APK exceeds the 2 GB maximum upload limit.');
        }
        const uploaded = await uploadViaChunks<{ path: string; report: ApkAnalysisReport }>(file, {
          targetDir: 'apks',
          analyzeApk: true,
          onProgress,
        });
        await localWorkstation.mirrorUploadedApkFile(file, uploaded.path).catch(() => {});
        localWorkstation.cacheApkReport(uploaded.report);
        return uploaded;
      },
      async () => {
        const uploaded = await localWorkstation.uploadApk(file);
        onProgress?.({ loaded: file.size, total: file.size, percent: 100 });
        return uploaded;
      },
    );
    void persistApkToCloudIfSignedIn(res.report);
    void persistFileToCloudIfSignedIn({
      path: res.path,
      isDirectory: false,
      isBinary: true,
      size: res.report.fileSize,
      content: '',
      encoding: 'metadata-only',
    });
    return res;
  },
  analyzeApk: async (apkPath: string) => {
    const res = await withHybridItemFallback(
      async () => {
        const remote = await apiJson<{ report: ApkAnalysisReport }>('/api/apk/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ apkPath }),
        });
        localWorkstation.cacheApkReport(remote.report);
        return remote;
      },
      () => localWorkstation.analyzeApk(apkPath),
      () => localWorkstation.hasEntry(apkPath) || Boolean(localWorkstation.getApkSnapshot(apkPath)),
    );
    void persistApkToCloudIfSignedIn(res.report);
    return res;
  },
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
  traceApkElement: (apkId: string, layoutFile: string, nodeId: string, apkPath?: string) =>
    withHybridItemFallback(
      () =>
        apiJson<{ trace: TapToCodeTrace }>('/api/apk/trace', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ apkId, layoutFile, nodeId, apkPath }),
        }),
      () => localWorkstation.traceApkElement(apkId, layoutFile, nodeId),
      () => localWorkstation.hasAnalyzedApk(apkId),
    ),
  repackageApk: (
    apkId: string,
    modifications: { entryPath: string; content: string; encoding?: 'utf8' | 'axml' }[],
    signerAlias = 'aimanager-dev-key',
    resourceOverrides?: Record<string, string>,
    apkPath?: string,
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
          body: JSON.stringify({ apkId, apkPath, modifications, signerAlias, resourceOverrides }),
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
  checkGeminiStatus: async (model?: string, force = false): Promise<GeminiModelStatus> => {
    const cacheKey = `${getApiBaseUrl()}|${model || '__default__'}`;
    if (!force) {
      const cached = clientGeminiStatusCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.status;
      }
    }
    const qs = new URLSearchParams();
    if (model) qs.set('model', model);
    if (force) qs.set('force', 'true');
    const queryStr = qs.toString();
    const status = await apiJson<GeminiModelStatus>(
      queryStr ? `/api/gemini/status?${queryStr}` : '/api/gemini/status',
      undefined,
      10_000,
    );
    clientGeminiStatusCache.set(cacheKey, {
      status,
      expiresAt: Date.now() + (status.available ? 60_000 : 15_000),
    });
    return status;
  },
  setGeminiModel: async (model: string) => {
    const res = await apiJson<{ activeModel: string }>(
      '/api/gemini/model',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model }),
      },
      10_000,
    );
    clearGeminiStatusCache();
    return res;
  },
  chatWithAgent: async (
    prompt: string,
    history: { role: 'user' | 'assistant'; content: string }[],
    activeContext: {
      activeFile?: string;
      activeProject?: string;
      activeApk?: string;
      availableApks?: string[];
      apkSnapshots?: CompactApkAiSnapshot[];
      currentDestination?: DestinationId;
      themePreference?: 'dark' | 'light' | 'system';
      recentToolHistory?: {
        toolName: string;
        args: Record<string, unknown>;
        summary: string;
        status: 'ok' | 'error';
        timestamp: string;
      }[];
    },
  ) => {
    // Automatically enrich context with ALL local/cloud APK snapshots so Gemini can inspect & recall ANY uploaded APK
    const localApks = localWorkstation.listApks().apks.map((a) => a.path);
    const mergedApkPaths = Array.from(
      new Set([...(activeContext.availableApks || []), ...localApks, ...(activeContext.activeApk ? [activeContext.activeApk] : [])]),
    );
    let snapshots = activeContext.apkSnapshots ?? localWorkstation.getAllApkSnapshots();

    // Auto-decode up to 6 local APKs that don't yet have a cached snapshot so AI sees every uploaded APK immediately
    const missingLocalApks = mergedApkPaths
      .filter((p) => !snapshots.some((s) => s.originalPath === p) && localWorkstation.hasEntry(p))
      .slice(0, 6);
    for (const apkPath of missingLocalApks) {
      try {
        await localWorkstation.analyzeApk(apkPath);
      } catch {
        // non-fatal
      }
    }
    if (missingLocalApks.length > 0) {
      snapshots = localWorkstation.getAllApkSnapshots();
    }

    // Prioritize activeApk snapshot first, cap to 6 snapshots to keep HTTP body compact
    const sortedSnapshots = [
      ...snapshots.filter((s) => s.originalPath === activeContext.activeApk),
      ...snapshots.filter((s) => s.originalPath !== activeContext.activeApk),
    ].slice(0, 6);

    return apiJson<{
      reply: string;
      model: string;
      toolCalls: AgentToolCallLog[];
      stagedPatchIds: string[];
      workflowStages?: string[];
      clientActions?: AgentClientAction[];
    }>('/api/gemini/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        history,
        activeContext: {
          ...activeContext,
          availableApks: mergedApkPaths,
          apkSnapshots: sortedSnapshots,
        },
      }),
    });
  },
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
      clientActions?: AgentClientAction[];
    }>('/api/gemini/repair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath, errorContext }),
    }),
  runProjectAudit: (targetPath: string) => {
    const apkSnapshot = isApkPath(targetPath) ? localWorkstation.getApkSnapshot(targetPath) : null;
    return apiJson<{ report: ProjectAuditReport }>('/api/gemini/audit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetPath, apkSnapshot }),
    });
  },
  runLocalApkReverseEngineer: async (
    prompt: string,
    apkPath?: string | null,
    opts?: {
      availableApks?: string[];
      recentToolHistory?: { toolName: string; args: Record<string, unknown>; summary: string; timestamp: string }[];
    },
  ): Promise<LocalReverseEngineerResult & { apkPath: string }> => {
    const localApks = localWorkstation.listApks().apks.map((a) => a.path);
    const mergedApks = Array.from(new Set([...(opts?.availableApks ?? []), ...localApks, ...(apkPath ? [apkPath] : [])]));
    const resolvedPath = apkPath || mergedApks[0] || '';

    const appControlRes = tryRunLocalAppControlOrRecall(prompt, {
      availableApks: mergedApks,
      activeApk: resolvedPath || null,
      recentToolHistory: opts?.recentToolHistory,
    });
    if (appControlRes) {
      return {
        ...appControlRes,
        apkPath: resolvedPath,
      };
    }

    if (!resolvedPath) {
      throw new Error(
        'No APK is loaded yet. Upload or import an APK in APK Workshop or File Manager first (or ask "open apk workshop").',
      );
    }
    const { report } =
      localWorkstation.hasEntry(resolvedPath) || Boolean(localWorkstation.getApkSnapshot(resolvedPath))
        ? await localWorkstation.analyzeApk(resolvedPath)
        : await api.analyzeApk(resolvedPath);
    return {
      ...runOnDeviceApkReverseEngineer(prompt, report),
      apkPath: resolvedPath,
    };
  },
  runLocalApkAudit: async (apkPath?: string | null): Promise<{ report: ProjectAuditReport }> => {
    const localApks = localWorkstation.listApks().apks.map((a) => a.path);
    const resolvedPath = apkPath || localApks[0] || '';
    if (!resolvedPath) {
      throw new Error('Select or upload an APK path (e.g. apks/app.apk) to run the On-Device Security Audit.');
    }
    const { report: apkReport } =
      localWorkstation.hasEntry(resolvedPath) || Boolean(localWorkstation.getApkSnapshot(resolvedPath))
        ? await localWorkstation.analyzeApk(resolvedPath)
        : await api.analyzeApk(resolvedPath);
    return { report: buildLocalApkAuditReport(apkReport) };
  },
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

  // GitHub OAuth & Public/Connected Repository Endpoints
  githubStatus: () =>
    apiJson<GitHubStatusResponse>('/api/auth/github/status', { cache: 'no-store' }),
  githubAuthUrl: () =>
    apiJson<{ configured: boolean; redirectUri: string; url: string | null; message?: string }>(
      '/api/auth/github/url',
      { cache: 'no-store' },
    ),
  githubLogout: () =>
    apiJson<{ ok: boolean }>('/api/auth/github/logout', { method: 'POST' }),
  listMyGitHubRepos: (limit = 40) =>
    apiJson<{ repos: GitHubRepoSummary[] }>(`/api/git/my-repos?limit=${limit}`),
  searchPublicGitHubRepos: async (query: string, limit = 15): Promise<{ totalCount: number; repos: GitHubRepoSummary[] }> => {
    try {
      return await apiJson<{ totalCount: number; repos: GitHubRepoSummary[] }>(
        `/api/git/search?q=${encodeURIComponent(query)}&limit=${limit}`,
      );
    } catch (err) {
      if (!isBackendUnavailableError(err)) throw err;
      // Direct read-only public GitHub API fallback in On-Device Mode
      const res = await fetch(
        `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=stars&order=desc&per_page=${Math.min(20, limit)}`,
        { headers: { Accept: 'application/vnd.github+json' } },
      );
      if (!res.ok) throw new Error(`Public GitHub search failed (HTTP ${res.status})`);
      const data = (await res.json()) as { total_count?: number; items?: Record<string, unknown>[] };
      return {
        totalCount: Number(data.total_count || 0),
        repos: (data.items || []).map((r) => ({
          fullName: String(r.full_name || ''),
          name: String(r.name || ''),
          owner: String(((r.owner ?? {}) as { login?: string }).login || ''),
          description: typeof r.description === 'string' ? r.description : null,
          private: Boolean(r.private),
          htmlUrl: String(r.html_url || ''),
          defaultBranch: String(r.default_branch || 'main'),
          language: typeof r.language === 'string' ? r.language : null,
          stars: Number(r.stargazers_count || 0),
          forks: Number(r.forks_count || 0),
          updatedAt: String(r.updated_at || ''),
          topics: Array.isArray(r.topics) ? r.topics.map(String).slice(0, 10) : [],
        })),
      };
    }
  },
  inspectGitHubRepo: async (
    repo: string,
    dirPath = '',
    ref?: string,
  ): Promise<{
    repo: GitHubRepoSummary;
    dirPath: string;
    ref: string;
    entries: GitHubRepoContentItem[];
    readmeSnippet: string | null;
  }> => {
    const qs = new URLSearchParams({ repo });
    if (dirPath) qs.set('path', dirPath);
    if (ref) qs.set('ref', ref);
    try {
      return await apiJson<{
        repo: GitHubRepoSummary;
        dirPath: string;
        ref: string;
        entries: GitHubRepoContentItem[];
        readmeSnippet: string | null;
      }>(`/api/git/repo?${qs.toString()}`);
    } catch (err) {
      if (!isBackendUnavailableError(err)) throw err;
      const cleaned = repo
        .trim()
        .replace(/^https?:\/\/(www\.)?github\.com\//i, '')
        .replace(/\.git$/i, '')
        .replace(/^\/+|\/+$/g, '');
      const parts = cleaned.split('/');
      if (parts.length < 2) throw new Error('Use owner/repo format (e.g. facebook/react).');
      const [owner, repoName] = parts;
      const metaRes = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}`);
      if (!metaRes.ok) throw new Error(`GitHub repo not found (HTTP ${metaRes.status})`);
      const meta = (await metaRes.json()) as Record<string, unknown>;
      const defaultBranch = ref || String(meta.default_branch || 'main');
      const pathSeg = dirPath ? `/${dirPath.split('/').map(encodeURIComponent).join('/')}` : '';
      const contentsRes = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/contents${pathSeg}?ref=${encodeURIComponent(defaultBranch)}`,
      );
      if (!contentsRes.ok) throw new Error(`Failed to list repo files (HTTP ${contentsRes.status})`);
      const listRaw = (await contentsRes.json()) as Record<string, unknown> | Record<string, unknown>[];
      const list = Array.isArray(listRaw) ? listRaw : [listRaw];
      return {
        repo: {
          fullName: String(meta.full_name || `${owner}/${repoName}`),
          name: String(meta.name || repoName),
          owner: String(((meta.owner ?? {}) as { login?: string }).login || owner),
          description: typeof meta.description === 'string' ? meta.description : null,
          private: Boolean(meta.private),
          htmlUrl: String(meta.html_url || ''),
          defaultBranch,
          language: typeof meta.language === 'string' ? meta.language : null,
          stars: Number(meta.stargazers_count || 0),
          forks: Number(meta.forks_count || 0),
          updatedAt: String(meta.updated_at || ''),
          topics: Array.isArray(meta.topics) ? meta.topics.map(String) : [],
        },
        dirPath,
        ref: defaultBranch,
        entries: list
          .map((item) => ({
            name: String(item.name || ''),
            path: String(item.path || ''),
            type: (item.type === 'dir' ? 'dir' : 'file') as GitHubRepoContentItem['type'],
            size: Number(item.size || 0),
            htmlUrl: typeof item.html_url === 'string' ? item.html_url : null,
          }))
          .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1)),
        readmeSnippet: null,
      };
    }
  },
  readGitHubFile: async (
    repo: string,
    filePath: string,
    ref?: string,
  ): Promise<{ fullName: string; path: string; ref: string; size: number; content: string; truncated: boolean }> => {
    const qs = new URLSearchParams({ repo, path: filePath });
    if (ref) qs.set('ref', ref);
    try {
      return await apiJson<{ fullName: string; path: string; ref: string; size: number; content: string; truncated: boolean }>(
        `/api/git/file?${qs.toString()}`,
      );
    } catch (err) {
      if (!isBackendUnavailableError(err)) throw err;
      const cleaned = repo
        .trim()
        .replace(/^https?:\/\/(www\.)?github\.com\//i, '')
        .replace(/\.git$/i, '')
        .replace(/^\/+|\/+$/g, '');
      const [owner, repoName] = cleaned.split('/');
      const pathSeg = filePath.split('/').map(encodeURIComponent).join('/');
      const res = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/contents/${pathSeg}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`,
      );
      if (!res.ok) throw new Error(`Failed to read GitHub file (HTTP ${res.status})`);
      const data = (await res.json()) as { content?: string; size?: number; path?: string };
      const decoded = data.content ? atob(data.content.replace(/\n/g, '')) : '';
      return {
        fullName: `${owner}/${repoName}`,
        path: data.path || filePath,
        ref: ref || 'default',
        size: Number(data.size || decoded.length),
        content: decoded.slice(0, 120_000),
        truncated: decoded.length > 120_000,
      };
    }
  },
  importGitHubRepo: async (
    repo: string,
    ref?: string,
  ): Promise<{
    fullName: string;
    branch: string;
    targetDir: string;
    importedFiles: string[];
    skippedFiles: number;
    totalBytes: number;
  }> => {
    const imported = await apiJson<{
      fullName: string;
      branch: string;
      targetDir: string;
      importedFiles: string[];
      skippedFiles: number;
      totalBytes: number;
    }>('/api/git/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo, ref }),
    });
    return imported;
  },
};

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.max(0, Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024))));
  const val = bytes / Math.pow(1024, i);
  return `${val >= 10 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
}
