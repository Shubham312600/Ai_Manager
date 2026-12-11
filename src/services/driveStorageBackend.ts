import { localWorkstation } from './localWorkstation';
import { getLargeBlob } from './apkBlobStore';
import { api, getWorkstationMode, resolveApiUrl } from './api';
import type {
  CloudApkRecord,
  CloudWorkspaceFileRecord,
  CompactApkAiSnapshot,
} from '../utils/cloudSyncHelpers';
import type { AgentMessage, UserBookmark } from '../types/workstation';

export const DRIVE_VAULT_FOLDER_NAME = 'AI Manager Vault';
export const DRIVE_VAULT_APKS_FOLDER_NAME = 'APKs';
export const DRIVE_VAULT_MANIFEST_NAME = 'ai-manager-vault-manifest.json';
const DRIVE_VAULT_SCHEMA_VERSION = 1;
const MAX_VAULT_APK_BYTES = 100 * 1024 * 1024; // 100 MB per APK binary via multipart/resumable Drive upload
const LOCAL_BOOKMARKS_KEY = 'ai_manager_bookmarks_v1';
const LOCAL_CHAT_KEY_BASE = 'ai_manager_agent_chat_v1';

export interface DriveVaultApkEntry {
  path: string;
  fileName: string;
  fileSize: number;
  sha256: string;
  packageName: string;
  versionName: string;
  versionCode: string;
  appLabel: string;
  driveFileId: string | null;
  summary: CompactApkAiSnapshot | null;
  updatedAt: string;
}

export interface DriveVaultManifest {
  schemaVersion: number;
  backedUpAt: string;
  sourceAccountHint: string | null;
  workspaceFiles: CloudWorkspaceFileRecord[];
  apks: DriveVaultApkEntry[];
  bookmarks: UserBookmark[];
  chatMessages: AgentMessage[];
}

export interface DriveVaultStatus {
  exists: boolean;
  folderId: string | null;
  manifestFileId: string | null;
  backedUpAt: string | null;
  fileCount: number;
  apkCount: number;
  apkBinaryCount: number;
  chatCount: number;
  bookmarkCount: number;
  sourceAccountHint: string | null;
}

export interface DriveVaultBackupResult {
  backedUpAt: string;
  fileCount: number;
  apkSnapshotCount: number;
  apkBinariesUploaded: number;
  apkBinariesSkipped: number;
  chatCount: number;
  bookmarkCount: number;
  folderId: string;
}

export interface DriveVaultRestoreResult {
  backedUpAt: string;
  restoredFiles: number;
  restoredApkSnapshots: number;
  restoredApkBinaries: number;
  restoredBookmarks: number;
  restoredChatMessages: number;
}

function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function buildDriveVaultManifest(params: {
  sourceAccountHint?: string | null;
  workspaceFiles: CloudWorkspaceFileRecord[];
  apks: DriveVaultApkEntry[];
  bookmarks?: UserBookmark[];
  chatMessages?: AgentMessage[];
  backedUpAt?: string;
}): DriveVaultManifest {
  return {
    schemaVersion: DRIVE_VAULT_SCHEMA_VERSION,
    backedUpAt: params.backedUpAt ?? new Date().toISOString(),
    sourceAccountHint: params.sourceAccountHint ?? null,
    workspaceFiles: params.workspaceFiles.slice(0, 500),
    apks: params.apks.slice(0, 60),
    bookmarks: (params.bookmarks ?? []).slice(0, 100),
    chatMessages: (params.chatMessages ?? []).slice(-80),
  };
}

export function parseDriveVaultManifest(raw: unknown): DriveVaultManifest {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Drive Vault manifest is empty or corrupted.');
  }
  const obj = raw as Partial<DriveVaultManifest>;
  if (typeof obj.schemaVersion !== 'number' || obj.schemaVersion < 1) {
    throw new Error('Unsupported Drive Vault manifest version.');
  }
  return {
    schemaVersion: obj.schemaVersion,
    backedUpAt: typeof obj.backedUpAt === 'string' ? obj.backedUpAt : new Date().toISOString(),
    sourceAccountHint: typeof obj.sourceAccountHint === 'string' ? obj.sourceAccountHint : null,
    workspaceFiles: Array.isArray(obj.workspaceFiles) ? obj.workspaceFiles : [],
    apks: Array.isArray(obj.apks) ? obj.apks : [],
    bookmarks: Array.isArray(obj.bookmarks) ? obj.bookmarks : [],
    chatMessages: Array.isArray(obj.chatMessages) ? obj.chatMessages : [],
  };
}

async function driveJsonFetch<T>(accessToken: string, url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.headers ?? {}),
    },
  });
  if (res.status === 401) {
    throw new Error('Google Drive session expired. Please reconnect Google Drive.');
  }
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(errBody.error?.message || `Google Drive API error (${res.status})`);
  }
  return (await res.json()) as T;
}

async function findDriveItemByName(
  accessToken: string,
  name: string,
  opts?: { mimeType?: string; parentId?: string },
): Promise<{ id: string; name: string; modifiedTime?: string } | null> {
  const qParts = [`name = '${escapeDriveQueryValue(name)}'`, 'trashed = false'];
  if (opts?.mimeType) {
    qParts.push(`mimeType = '${escapeDriveQueryValue(opts.mimeType)}'`);
  }
  if (opts?.parentId) {
    qParts.push(`'${escapeDriveQueryValue(opts.parentId)}' in parents`);
  }
  const params = new URLSearchParams({
    pageSize: '5',
    fields: 'files(id,name,modifiedTime)',
    orderBy: 'modifiedTime desc',
    q: qParts.join(' and '),
  });
  const data = await driveJsonFetch<{ files?: { id: string; name: string; modifiedTime?: string }[] }>(
    accessToken,
    `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
  );
  return data.files?.[0] ?? null;
}

async function ensureDriveFolder(accessToken: string, name: string, parentId?: string): Promise<string> {
  const existing = await findDriveItemByName(accessToken, name, {
    mimeType: 'application/vnd.google-apps.folder',
    parentId,
  });
  if (existing) return existing.id;

  const created = await driveJsonFetch<{ id: string }>(
    accessToken,
    'https://www.googleapis.com/drive/v3/files?fields=id',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        mimeType: 'application/vnd.google-apps.folder',
        ...(parentId ? { parents: [parentId] } : {}),
      }),
    },
  );
  return created.id;
}

async function uploadOrUpdateDriveBlob(
  accessToken: string,
  params: {
    name: string;
    parentId: string;
    mimeType: string;
    blob: Blob;
    existingFileId?: string | null;
  },
): Promise<string> {
  const metadata = params.existingFileId
    ? { name: params.name }
    : { name: params.name, parents: [params.parentId] };

  // Use resumable upload for blobs > 4 MB so large APKs upload reliably without memory bloat
  if (params.blob.size > 4 * 1024 * 1024) {
    const endpoint = params.existingFileId
      ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(params.existingFileId)}?uploadType=resumable&fields=id`
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id';

    const initRes = await fetch(endpoint, {
      method: params.existingFileId ? 'PATCH' : 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': params.mimeType,
        'X-Upload-Content-Length': String(params.blob.size),
      },
      body: JSON.stringify(metadata),
    });
    if (initRes.status === 401) {
      throw new Error('Google Drive session expired. Please reconnect Google Drive.');
    }
    if (!initRes.ok) {
      throw new Error(`Drive resumable upload init failed (${initRes.status})`);
    }
    const uploadUrl = initRes.headers.get('Location');
    if (!uploadUrl) {
      throw new Error('Drive resumable upload did not return an upload Location URL.');
    }
    const putRes = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': params.mimeType,
      },
      body: params.blob,
    });
    if (!putRes.ok) {
      throw new Error(`Drive resumable upload failed (${putRes.status})`);
    }
    const uploaded = (await putRes.json()) as { id: string };
    return uploaded.id;
  }

  const formData = new FormData();
  formData.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  formData.append('file', params.blob, params.name);

  const endpoint = params.existingFileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(params.existingFileId)}?uploadType=multipart&fields=id`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id';

  const res = await fetch(endpoint, {
    method: params.existingFileId ? 'PATCH' : 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body: formData,
  });
  if (res.status === 401) {
    throw new Error('Google Drive session expired. Please reconnect Google Drive.');
  }
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(errBody.error?.message || `Drive multipart upload failed (${res.status})`);
  }
  const uploaded = (await res.json()) as { id: string };
  return uploaded.id;
}

function readLocalBookmarks(): UserBookmark[] {
  try {
    const raw = localStorage.getItem(LOCAL_BOOKMARKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as UserBookmark[]) : [];
  } catch {
    return [];
  }
}

function readLocalChatHistory(userId?: string | null): AgentMessage[] {
  const keys = userId ? [`${LOCAL_CHAT_KEY_BASE}_${userId}`, LOCAL_CHAT_KEY_BASE] : [LOCAL_CHAT_KEY_BASE];
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed as AgentMessage[];
      }
    } catch {
      // continue
    }
  }
  return [];
}

async function resolveApkBinaryBlob(apkPath: string): Promise<Blob | null> {
  // 1. Check IndexedDB blob store first
  const localBlob = await getLargeBlob(apkPath).catch(() => null);
  if (localBlob && localBlob.size > 0) return localBlob;

  // 2. Check localWorkstation inline bytes
  if (localWorkstation.hasEntry(apkPath)) {
    try {
      const bytes = await localWorkstation.readFileBytesAsync(apkPath);
      if (bytes.byteLength > 0) {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        return new Blob([copy.buffer], { type: 'application/vnd.android.package-archive' });
      }
    } catch {
      // fall through
    }
  }

  // 3. Check remote server backend if available
  if (getWorkstationMode() !== 'local') {
    try {
      const res = await fetch(resolveApiUrl(`/api/files/download?path=${encodeURIComponent(apkPath)}`));
      if (res.ok) {
        const blob = await res.blob();
        if (blob.size > 0) return blob;
      }
    } catch {
      // unavailable
    }
  }

  return null;
}

export async function getDriveVaultStatus(accessToken: string): Promise<DriveVaultStatus> {
  const folder = await findDriveItemByName(accessToken, DRIVE_VAULT_FOLDER_NAME, {
    mimeType: 'application/vnd.google-apps.folder',
  });
  if (!folder) {
    return {
      exists: false,
      folderId: null,
      manifestFileId: null,
      backedUpAt: null,
      fileCount: 0,
      apkCount: 0,
      apkBinaryCount: 0,
      chatCount: 0,
      bookmarkCount: 0,
      sourceAccountHint: null,
    };
  }

  const manifestFile = await findDriveItemByName(accessToken, DRIVE_VAULT_MANIFEST_NAME, {
    parentId: folder.id,
  });
  if (!manifestFile) {
    return {
      exists: false,
      folderId: folder.id,
      manifestFileId: null,
      backedUpAt: null,
      fileCount: 0,
      apkCount: 0,
      apkBinaryCount: 0,
      chatCount: 0,
      bookmarkCount: 0,
      sourceAccountHint: null,
    };
  }

  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(manifestFile.id)}?alt=media`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (!res.ok) {
    return {
      exists: true,
      folderId: folder.id,
      manifestFileId: manifestFile.id,
      backedUpAt: manifestFile.modifiedTime ?? null,
      fileCount: 0,
      apkCount: 0,
      apkBinaryCount: 0,
      chatCount: 0,
      bookmarkCount: 0,
      sourceAccountHint: null,
    };
  }

  const manifest = parseDriveVaultManifest(await res.json());
  return {
    exists: true,
    folderId: folder.id,
    manifestFileId: manifestFile.id,
    backedUpAt: manifest.backedUpAt,
    fileCount: manifest.workspaceFiles.length,
    apkCount: manifest.apks.length,
    apkBinaryCount: manifest.apks.filter((a) => Boolean(a.driveFileId)).length,
    chatCount: manifest.chatMessages.length,
    bookmarkCount: manifest.bookmarks.length,
    sourceAccountHint: manifest.sourceAccountHint,
  };
}

export async function backupWorkspaceToDriveVault(
  accessToken: string,
  opts?: {
    userId?: string | null;
    accountHint?: string | null;
    onProgress?: (stage: string) => void;
  },
): Promise<DriveVaultBackupResult> {
  opts?.onProgress?.('Preparing AI Manager Vault folders in Google Drive...');
  const vaultFolderId = await ensureDriveFolder(accessToken, DRIVE_VAULT_FOLDER_NAME);
  const apksFolderId = await ensureDriveFolder(accessToken, DRIVE_VAULT_APKS_FOLDER_NAME, vaultFolderId);

  const now = new Date().toISOString();
  const exportableFiles = localWorkstation.getExportableFilesForCloud();
  const workspaceFiles: CloudWorkspaceFileRecord[] = exportableFiles.map((f, idx) => ({
    id: `vf_${idx}_${f.path.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60)}`,
    path: f.path,
    name: f.path.split('/').pop() || 'file',
    isDirectory: f.isDirectory,
    isBinary: f.isBinary,
    size: f.size,
    content: f.content,
    encoding: f.encoding,
    updatedAt: now,
  }));

  // Collect all APKs from local workstation, snapshots, and remote backend (if connected)
  const snapshots = localWorkstation.getAllApkSnapshots();
  const snapshotByPath = new Map<string, CompactApkAiSnapshot>();
  for (const snap of snapshots) {
    snapshotByPath.set(snap.originalPath, snap);
  }

  const apkPathSet = new Set<string>([
    ...localWorkstation.listApks().apks.map((a) => a.path),
    ...snapshots.map((s) => s.originalPath),
  ]);
  if (getWorkstationMode() !== 'local') {
    try {
      const remoteApks = await api.listApks();
      for (const a of remoteApks.apks) apkPathSet.add(a.path);
    } catch {
      // ignore if backend unavailable
    }
  }

  const apkEntries: DriveVaultApkEntry[] = [];
  let apkBinariesUploaded = 0;
  let apkBinariesSkipped = 0;

  for (const apkPath of Array.from(apkPathSet)) {
    const fileName = apkPath.split('/').pop() || 'app.apk';
    let snap = snapshotByPath.get(apkPath) ?? null;

    // Decode snapshot if missing and locally readable
    if (!snap && localWorkstation.hasEntry(apkPath)) {
      try {
        opts?.onProgress?.(`Indexing APK metadata for ${fileName}...`);
        const analyzed = await localWorkstation.analyzeApk(apkPath);
        snap = localWorkstation.getApkSnapshot(apkPath) ?? null;
        if (!snap && analyzed.report) {
          localWorkstation.cacheApkReport(analyzed.report);
          snap = localWorkstation.getApkSnapshot(apkPath);
        }
      } catch {
        // non-fatal
      }
    }

    let driveFileId: string | null = null;
    const blob = await resolveApkBinaryBlob(apkPath);
    if (blob && blob.size > 0 && blob.size <= MAX_VAULT_APK_BYTES) {
      opts?.onProgress?.(`Uploading ${fileName} (${Math.max(1, Math.round(blob.size / 1024))} KB) to Drive Vault...`);
      const existingDriveApk = await findDriveItemByName(accessToken, fileName, { parentId: apksFolderId });
      driveFileId = await uploadOrUpdateDriveBlob(accessToken, {
        name: fileName,
        parentId: apksFolderId,
        mimeType: 'application/vnd.android.package-archive',
        blob,
        existingFileId: existingDriveApk?.id ?? null,
      });
      apkBinariesUploaded++;
    } else if (blob && blob.size > MAX_VAULT_APK_BYTES) {
      apkBinariesSkipped++;
    }

    apkEntries.push({
      path: apkPath,
      fileName,
      fileSize: blob?.size ?? snap?.fileSize ?? 0,
      sha256: snap?.sha256 ?? '',
      packageName: snap?.manifest.packageName ?? '',
      versionName: snap?.manifest.versionName ?? '',
      versionCode: snap?.manifest.versionCode ?? '',
      appLabel: snap?.manifest.appLabel ?? fileName,
      driveFileId,
      summary: snap,
      updatedAt: now,
    });
  }

  const bookmarks = readLocalBookmarks();
  const chatMessages = readLocalChatHistory(opts?.userId);

  const manifest = buildDriveVaultManifest({
    sourceAccountHint: opts?.accountHint ?? null,
    workspaceFiles,
    apks: apkEntries,
    bookmarks,
    chatMessages,
    backedUpAt: now,
  });

  opts?.onProgress?.('Writing Vault manifest to Google Drive...');
  const existingManifest = await findDriveItemByName(accessToken, DRIVE_VAULT_MANIFEST_NAME, {
    parentId: vaultFolderId,
  });
  await uploadOrUpdateDriveBlob(accessToken, {
    name: DRIVE_VAULT_MANIFEST_NAME,
    parentId: vaultFolderId,
    mimeType: 'application/json',
    blob: new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }),
    existingFileId: existingManifest?.id ?? null,
  });

  return {
    backedUpAt: now,
    fileCount: workspaceFiles.length,
    apkSnapshotCount: apkEntries.filter((a) => Boolean(a.summary)).length,
    apkBinariesUploaded,
    apkBinariesSkipped,
    chatCount: chatMessages.length,
    bookmarkCount: bookmarks.length,
    folderId: vaultFolderId,
  };
}

export async function restoreWorkspaceFromDriveVault(
  accessToken: string,
  opts?: {
    userId?: string | null;
    onProgress?: (stage: string) => void;
  },
): Promise<DriveVaultRestoreResult> {
  opts?.onProgress?.('Locating AI Manager Vault in Google Drive...');
  const vaultFolder = await findDriveItemByName(accessToken, DRIVE_VAULT_FOLDER_NAME, {
    mimeType: 'application/vnd.google-apps.folder',
  });
  if (!vaultFolder) {
    throw new Error(`No "${DRIVE_VAULT_FOLDER_NAME}" folder found in this Google Drive account.`);
  }
  const manifestFile = await findDriveItemByName(accessToken, DRIVE_VAULT_MANIFEST_NAME, {
    parentId: vaultFolder.id,
  });
  if (!manifestFile) {
    throw new Error(`Vault folder found, but "${DRIVE_VAULT_MANIFEST_NAME}" is missing.`);
  }

  opts?.onProgress?.('Downloading Vault manifest...');
  const manifestRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(manifestFile.id)}?alt=media`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (manifestRes.status === 401) {
    throw new Error('Google Drive session expired. Please reconnect Google Drive.');
  }
  if (!manifestRes.ok) {
    throw new Error(`Failed to download Vault manifest (${manifestRes.status})`);
  }
  const manifest = parseDriveVaultManifest(await manifestRes.json());

  // 1. Hydrate workspace files & APK reverse-engineering snapshots into localWorkstation
  opts?.onProgress?.('Restoring workspace files and APK reverse-engineering snapshots...');
  const cloudApkRecords: CloudApkRecord[] = manifest.apks.map((a, idx) => ({
    id: `drive_apk_${idx}`,
    path: a.path,
    fileName: a.fileName,
    packageName: a.packageName,
    versionName: a.versionName,
    versionCode: a.versionCode,
    appLabel: a.appLabel,
    fileSize: a.fileSize,
    sha256: a.sha256,
    summary: a.summary,
    updatedAt: a.updatedAt,
  }));
  const hydrated = localWorkstation.hydrateFromCloud(manifest.workspaceFiles, cloudApkRecords);

  // Mirror restored text files to remote backend if online
  if (getWorkstationMode() !== 'local') {
    for (const file of manifest.workspaceFiles) {
      if (!file.isDirectory && !file.isBinary && file.encoding === 'utf8' && file.content) {
        try {
          await api.writeFile(file.path, file.content);
        } catch {
          // non-fatal
        }
      }
    }
  }

  // 2. Download backed-up binary APKs from Drive Vault into IndexedDB / workspace
  let restoredApkBinaries = 0;
  for (const apkEntry of manifest.apks) {
    if (!apkEntry.driveFileId) continue;
    try {
      opts?.onProgress?.(`Downloading APK binary ${apkEntry.fileName}...`);
      const binRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(apkEntry.driveFileId)}?alt=media`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if (!binRes.ok) continue;
      const blob = await binRes.blob();
      if (blob.size === 0) continue;

      const parentDir = apkEntry.path.includes('/') ? apkEntry.path.slice(0, apkEntry.path.lastIndexOf('/')) : 'apks';
      const fileObj = new File([blob], apkEntry.fileName, { type: 'application/vnd.android.package-archive' });
      await localWorkstation.uploadFile(fileObj, parentDir || 'apks');

      // Mirror APK to backend if online
      if (getWorkstationMode() !== 'local') {
        try {
          await api.uploadFile(fileObj, parentDir || 'apks');
        } catch {
          // keep local copy even if remote mirror fails
        }
      }
      restoredApkBinaries++;
    } catch {
      // continue restoring other APKs
    }
  }

  // 3. Restore bookmarks (merging with existing without duplicates)
  let restoredBookmarks = 0;
  if (manifest.bookmarks.length > 0) {
    try {
      const existing = readLocalBookmarks();
      const byPath = new Map<string, UserBookmark>();
      for (const b of existing) byPath.set(b.path, b);
      for (const b of manifest.bookmarks) {
        if (!byPath.has(b.path)) {
          byPath.set(b.path, b);
          restoredBookmarks++;
        }
      }
      localStorage.setItem(LOCAL_BOOKMARKS_KEY, JSON.stringify(Array.from(byPath.values())));
    } catch {
      // ignore storage quota errors
    }
  }

  // 4. Restore AI chat history into both active user key and default key so ID switches never lose chat
  let restoredChatMessages = 0;
  if (manifest.chatMessages.length > 0) {
    try {
      const serialized = JSON.stringify(manifest.chatMessages.slice(-60));
      localStorage.setItem(LOCAL_CHAT_KEY_BASE, serialized);
      if (opts?.userId) {
        localStorage.setItem(`${LOCAL_CHAT_KEY_BASE}_${opts.userId}`, serialized);
      }
      restoredChatMessages = manifest.chatMessages.length;
    } catch {
      // ignore
    }
  }

  return {
    backedUpAt: manifest.backedUpAt,
    restoredFiles: hydrated.restoredFiles,
    restoredApkSnapshots: hydrated.restoredApks,
    restoredApkBinaries,
    restoredBookmarks,
    restoredChatMessages,
  };
}
