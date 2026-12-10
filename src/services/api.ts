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
  RecycleBinEntry,
  StagedPatch,
  StorageBreakdown,
  TapToCodeTrace,
} from '../types/workstation';

const API_BASE_STORAGE_KEY = 'ai_manager_api_base_url_v1';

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
    throw new Error('Enter a valid http:// or https:// server URL, or leave blank for same-origin.');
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
  return trimmed;
}

export function resolveApiUrl(url: string): string {
  if (!url.startsWith('/api/')) return url;
  const base = getApiBaseUrl();
  return base ? `${base}${url}` : url;
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(resolveApiUrl(url), init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getOverview: () =>
    apiJson<{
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
    }>('/api/overview'),

  listFiles: (path = '', opts: { hidden?: boolean; sortBy?: string; sortDir?: string; filter?: string } = {}) => {
    const qs = new URLSearchParams({
      path,
      hidden: String(Boolean(opts.hidden)),
      sortBy: opts.sortBy ?? 'name',
      sortDir: opts.sortDir ?? 'asc',
    });
    if (opts.filter) qs.set('filter', opts.filter);
    return apiJson<{ path: string; parentPath: string | null; entries: FileEntry[] }>(`/api/files/list?${qs}`);
  },

  readFile: (path: string) =>
    apiJson<{ path: string; content: string; size: number; modifiedAt: string; lineEnding: 'LF' | 'CRLF'; isBinary: boolean }>(
      `/api/files/read?path=${encodeURIComponent(path)}`,
    ),

  writeFile: (path: string, content: string) =>
    apiJson<{ path: string; size: number; modifiedAt: string }>('/api/files/write', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, content }),
    }),

  createEntry: (parentPath: string, name: string, type: 'file' | 'folder', content = '') =>
    apiJson<{ path: string }>('/api/files/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentPath, name, type, content }),
    }),

  renameEntry: (path: string, newName: string) =>
    apiJson<{ path: string }>('/api/files/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, newName }),
    }),

  transferEntry: (sourcePath: string, destDir: string, mode: 'copy' | 'move') =>
    apiJson<{ path: string }>('/api/files/transfer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourcePath, destDir, mode }),
    }),

  deleteEntry: (path: string, permanent = false) =>
    apiJson<{ deleted: boolean; recycleEntry?: RecycleBinEntry }>('/api/files/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, permanent }),
    }),

  getFileProperties: (path: string) => apiJson<FileProperties>(`/api/files/properties?path=${encodeURIComponent(path)}`),

  searchFiles: (q: string, path = '', content = true) =>
    apiJson<{ matches: { path: string; name: string; isDirectory: boolean; matchLine?: number; snippet?: string }[] }>(
      `/api/files/search?q=${encodeURIComponent(q)}&path=${encodeURIComponent(path)}&content=${content}`,
    ),

  readHex: (path: string, offset = 0, length = 512) =>
    apiJson<{ path: string; totalSize: number; offset: number; length: number; bytes: number[] }>(
      `/api/files/hex?path=${encodeURIComponent(path)}&offset=${offset}&length=${length}`,
    ),

  patchHex: (path: string, offset: number, bytes: number[]) =>
    apiJson<{ path: string; totalSize: number }>('/api/files/hex/patch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, offset, bytes }),
    }),

  compareFiles: (leftPath: string, rightPath: string) =>
    apiJson<{ left: { path: string; content: string }; right: { path: string; content: string }; unifiedDiff: string }>(
      '/api/files/compare',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ leftPath, rightPath }),
      },
    ),

  uploadFile: async (file: File, targetDir = 'projects') => {
    const form = new FormData();
    form.append('file', file);
    form.append('targetDir', targetDir);
    return apiJson<{ path: string; size: number }>('/api/files/upload', { method: 'POST', body: form });
  },

  listRecycleBin: () => apiJson<{ entries: RecycleBinEntry[] }>('/api/recycle-bin'),
  restoreRecycleBin: (id: string) =>
    apiJson<{ restoredPath: string }>('/api/recycle-bin/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    }),
  purgeRecycleBin: (id?: string) =>
    apiJson<{ ok: boolean }>('/api/recycle-bin/purge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    }),

  analyzeStorage: () => apiJson<StorageBreakdown>('/api/storage/analyze'),

  // Checkpoints
  listCheckpoints: () => apiJson<{ checkpoints: CheckpointRecord[] }>('/api/checkpoints'),
  createCheckpoint: (projectPath: string, label: string, description = '') =>
    apiJson<{ checkpoint: CheckpointRecord }>('/api/checkpoints', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectPath, label, description }),
    }),
  rollbackCheckpoint: (checkpointId: string) =>
    apiJson<{ checkpoint: CheckpointRecord }>('/api/checkpoints/rollback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ checkpointId }),
    }),

  // Archives
  getArchiveFormats: () =>
    apiJson<{
      formats: { format: string; extensions: string[]; inspect: boolean; extract: boolean; create: boolean; edit: boolean; note: string }[];
    }>('/api/archives/formats'),
  inspectArchive: (path: string) => apiJson<ArchiveInspection>(`/api/archives/inspect?path=${encodeURIComponent(path)}`),
  extractArchive: (archivePath: string, destDir: string) =>
    apiJson<{ destination: string; extractedFiles: number; skippedUnsafe: number }>('/api/archives/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archivePath, destDir }),
    }),
  createArchive: (sourcePaths: string[], outputPath: string, level: 0 | 1 | 6 | 9 = 6) =>
    apiJson<{ archivePath: string; fileCount: number; size: number }>('/api/archives/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourcePaths, outputPath, level }),
    }),

  // APK Workshop & Tap-to-Code
  listApks: () => apiJson<{ apks: { path: string; name: string; size: number; modifiedAt: string }[] }>('/api/apk/list'),
  uploadApk: async (file: File) => {
    const form = new FormData();
    form.append('apk', file);
    return apiJson<{ path: string; report: ApkAnalysisReport }>('/api/apk/upload', { method: 'POST', body: form });
  },
  analyzeApk: (apkPath: string) =>
    apiJson<{ report: ApkAnalysisReport }>('/api/apk/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apkPath }),
    }),
  traceApkElement: (apkId: string, layoutFile: string, nodeId: string) =>
    apiJson<{ trace: TapToCodeTrace }>('/api/apk/trace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apkId, layoutFile, nodeId }),
    }),
  repackageApk: (
    apkId: string,
    modifications: { entryPath: string; content: string; encoding?: 'utf8' | 'axml' }[],
    signerAlias = 'aimanager-dev-key',
    resourceOverrides?: Record<string, string>,
  ) =>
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

  // Execution & Build Center
  getRuntimes: (refresh = false) =>
    apiJson<{ runtimes: DetectedRuntime[]; history: ExecutionResult[] }>(`/api/runtimes?refresh=${refresh}`),
  executeFile: (filePath: string) =>
    apiJson<{ result: ExecutionResult }>('/api/execute/file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath }),
    }),
  runTerminal: (command: string, cwd = '') =>
    apiJson<{ result: ExecutionResult }>('/api/terminal/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command, cwd }),
    }),
  inspectBuild: (path: string) =>
    apiJson<{
      projectPath: string;
      detectedStack: string[];
      runnableFiles: string[];
      canPreviewWeb: boolean;
      entryHtml: string | null;
      availableRuntimes: DetectedRuntime[];
    }>(`/api/build/inspect?path=${encodeURIComponent(path)}`),

  // Gemini AI Agent, Audits & Patches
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
    apiJson<{ reply: string; model: string; toolCalls: AgentToolCallLog[]; stagedPatchIds: string[] }>('/api/gemini/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, history, activeContext }),
    }),
  runProjectAudit: (targetPath: string) =>
    apiJson<{ report: ProjectAuditReport }>('/api/gemini/audit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetPath }),
    }),
  listAudits: () => apiJson<{ audits: ProjectAuditReport[] }>('/api/gemini/audits'),
  listPatches: () => apiJson<{ patches: StagedPatch[] }>('/api/patches'),
  stagePatch: (payload: {
    filePath: string;
    modifiedContent: string;
    title: string;
    explanation: string;
    source?: 'gemini-agent' | 'apk-studio' | 'manual';
  }) =>
    apiJson<{ patch: StagedPatch }>('/api/patches/stage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  resolvePatch: (id: string, action: 'apply' | 'reject' | 'revert') =>
    apiJson<{ patch: StagedPatch; checkpointId?: string }>(`/api/patches/${encodeURIComponent(id)}/${action}`, {
      method: 'POST',
    }),
};

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, i);
  return `${val >= 10 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
}
