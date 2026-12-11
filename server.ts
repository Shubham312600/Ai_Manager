import express from 'express';
import { randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import multer from 'multer';
import path from 'node:path';
import os from 'node:os';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import { createServer as createViteServer } from 'vite';
import { createTwoFilesPatch } from 'diff';
import {
  APKS_DIR,
  analyzeStorage,
  copyOrMoveEntry,
  createCheckpoint,
  createEntry,
  deleteToRecycleBin,
  ensureWorkspaceInitialized,
  getFileProperties,
  listCheckpoints,
  listDirectory,
  listRecycleBin,
  patchHexBytes,
  purgeRecycleBin,
  readHexSlice,
  readTextFile,
  renameEntry,
  resolveSafePath,
  restoreFromRecycleBin,
  rollbackCheckpoint,
  searchWorkspace,
  toRelativeWorkspacePath,
  writeTextFile,
} from './server/services/workspaceFs.ts';
import {
  ARCHIVE_FORMAT_SUPPORT,
  createZipArchive,
  extractArchive,
  inspectArchive,
} from './server/services/archiveEngine.ts';
import {
  analyzeApkFile,
  listWorkspaceApks,
  readApkEntryContent,
  repackageAndSignApk,
  traceLayoutElementToCodeAsync,
} from './server/services/apkEngine.ts';
import {
  detectHostRuntimes,
  executeWorkspaceFile,
  getExecutionHistory,
  inspectProjectBuildCapabilities,
  runConfinedTerminalCommand,
} from './server/services/executionEngine.ts';
import {
  buildProjectIndex,
  checkModelAvailability,
  createStagedPatch,
  getSelectedModel,
  getWorkspaceOverviewStats,
  listAuditReports,
  listStagedPatchesWithConflictCheck,
  resolveStagedPatch,
  runAutoDebugRepair,
  runGeminiAgentTurn,
  runStructuredProjectAudit,
  setSelectedModel,
  type AgentActiveContext,
} from './server/services/geminiAgent.ts';
import {
  authorizeWorkspaceOwner,
  buildGitHubAuthorizeUrl,
  consumeOAuthState,
  createOAuthState,
  deleteSessionToken,
  exchangeGitHubCodeForToken,
  getGitHubUserProfile,
  getRedirectUri,
  getSessionEntry,
  getSessionToken,
  importGitHubRepoToWorkspace,
  inspectGitHubRepo,
  isGitHubOAuthConfigured,
  listUserGitHubRepos,
  OAUTH_NONCE_COOKIE,
  OAUTH_SESSION_COOKIE,
  readGitHubRepoFile,
  renderOAuthCallbackHtml,
  saveSessionToken,
  searchPublicGitHubRepos,
} from './server/services/githubService.ts';
import { UploadQuota, UploadRateLimiter } from './server/services/uploadSecurity.ts';
import type { CompactApkAiSnapshot } from './src/utils/cloudSyncHelpers.ts';

const PORT = Number(process.env.PORT) || 3000;
const app = express();
app.set('trust proxy', 1);

function normalizeOrigin(raw?: string): string | null {
  if (!raw) return null;
  try {
    return new URL(raw.trim()).origin;
  } catch {
    return null;
  }
}

const ALLOWED_CROSS_ORIGINS = new Set(
  [
    'https://localhost',
    'http://localhost',
    'http://localhost:3000',
    'capacitor://localhost',
    normalizeOrigin(process.env.APP_URL),
    ...(process.env.ALLOWED_ORIGIN ? process.env.ALLOWED_ORIGIN.split(',').map(normalizeOrigin) : []),
    ...(process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',').map(normalizeOrigin) : []),
  ].filter((origin): origin is string => Boolean(origin)),
);

app.use('/api', (req, res, next) => {
  const origin = normalizeOrigin(req.headers.origin);
  if (origin && ALLOWED_CROSS_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
  }
  next();
});

app.use(cookieParser());

// The process currently has one shared filesystem workspace. Keep every workspace,
// archive, APK, preview, Git import, Gemini, and execution API behind the verified
// GitHub session and configured owner until per-user/project storage is implemented.
const publicApiRoutes = new Set([
  'GET /api/auth/github/url',
  'GET /api/auth/url',
  'GET /api/auth/github/status',
  'POST /api/auth/github/logout',
]);

app.use('/api', (req, res, next) => {
  const apiPath = `${req.baseUrl}${req.path}`;
  const rawOrigin = req.headers.origin;
  const requestOrigin = normalizeOrigin(rawOrigin);
  const originIsTrusted = Boolean(requestOrigin && ALLOWED_CROSS_ORIGINS.has(requestOrigin));

  if ((rawOrigin && !originIsTrusted) || (!rawOrigin && !['GET', 'HEAD'].includes(req.method))) {
    return res.status(403).json({ error: 'A trusted request origin is required.' });
  }

  if (publicApiRoutes.has(`${req.method} ${apiPath}`)) {
    return next();
  }

  const sessionId = typeof req.cookies?.[OAUTH_SESSION_COOKIE] === 'string'
    ? req.cookies[OAUTH_SESSION_COOKIE]
    : null;
  const session = getSessionEntry(sessionId);
  const failure = authorizeWorkspaceOwner(session?.user?.login);
  if (failure) {
    return res.status(failure.status).json({ error: failure.error });
  }

  const authenticatedUser = session?.user?.login;
  if (!authenticatedUser) {
    return res.status(401).json({ error: 'A verified user session is required.' });
  }
  res.locals.authenticatedUser = authenticatedUser.toLowerCase();

  next();
});

app.use(express.json({ limit: '15mb' }));

const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
const MAX_MULTIPART_OVERHEAD_BYTES = 1024 * 1024;
const MAX_MULTIPART_BODY_BYTES = MAX_UPLOAD_BYTES + MAX_MULTIPART_OVERHEAD_BYTES;
const CHUNK_UPLOAD_BYTES = 4 * 1024 * 1024;
const UPLOAD_TMP_DIR = path.join(os.tmpdir(), 'ai-manager-uploads');
fsSync.mkdirSync(UPLOAD_TMP_DIR, { recursive: true });

const uploadQuota = new UploadQuota({
  maxActiveUploadsPerOwner: 4,
  maxActiveUploadsTotal: 4,
  maxBytesPerOwner: MAX_UPLOAD_BYTES,
  maxBytesTotal: MAX_UPLOAD_BYTES,
});
const uploadRateLimiter = new UploadRateLimiter();

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      fsSync.mkdirSync(UPLOAD_TMP_DIR, { recursive: true });
      cb(null, UPLOAD_TMP_DIR);
    },
    filename: (_req, file, cb) => {
      const safe = path.basename(file.originalname || 'upload.bin')
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .slice(0, 180) || 'upload.bin';
      cb(null, randomUUID() + '_' + safe);
    },
  }),
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    fieldNameSize: 100,
    fieldSize: 64 * 1024,
    fields: 8,
    files: 1,
    parts: 10,
  },
});

function getAuthenticatedUploadOwner(res: express.Response): string | null {
  const owner = res.locals.authenticatedUser;
  return typeof owner === 'string' && owner.trim() ? owner.trim().toLowerCase() : null;
}

function uploadRateLimit(action: string, requestsPerMinute: number): express.RequestHandler {
  return (_req, res, next) => {
    const owner = getAuthenticatedUploadOwner(res);
    if (!owner) return res.status(401).json({ error: 'A verified user session is required.' });

    const result = uploadRateLimiter.consume(owner + ':' + action, requestsPerMinute, 60_000);
    if (!result.allowed) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))));
      return res.status(429).json({ error: 'Upload request rate limit exceeded. Try again shortly.' });
    }
    next();
  };
}

function withMultipartUpload(fieldName: string): express.RequestHandler {
  return (req, res, next) => {
    const owner = getAuthenticatedUploadOwner(res);
    if (!owner) return res.status(401).json({ error: 'A verified user session is required.' });

    const contentLength = req.headers['content-length'];
    let reservedBytes = MAX_UPLOAD_BYTES;
    if (contentLength !== undefined) {
      if (!/^\d+$/.test(contentLength)) {
        return res.status(400).json({ error: 'Invalid Content-Length header.' });
      }
      const parsedLength = Number(contentLength);
      if (!Number.isSafeInteger(parsedLength)) {
        return res.status(400).json({ error: 'Invalid Content-Length header.' });
      }
      if (parsedLength > MAX_MULTIPART_BODY_BYTES) {
        return res.status(413).json({ error: 'Upload request exceeds the maximum body size.' });
      }
      reservedBytes = Math.min(parsedLength, MAX_UPLOAD_BYTES);
    }

    const reservationId = randomUUID();
    if (!uploadQuota.reserve(owner, reservationId, reservedBytes)) {
      res.setHeader('Retry-After', '60');
      return res.status(429).json({ error: 'Temporary upload storage is at capacity. Try again shortly.' });
    }

    let released = false;
    const releaseReservation = () => {
      if (released) return;
      released = true;
      uploadQuota.release(owner, reservationId);
    };
    res.once('finish', releaseReservation);
    res.once('close', releaseReservation);

    upload.single(fieldName)(req, res, (error: unknown) => {
      if (error) {
        releaseReservation();
        return next(error);
      }

      const actualBytes = req.file?.size ?? 0;
      if (!uploadQuota.resize(owner, reservationId, actualBytes)) {
        const tmpPath = req.file?.path;
        if (tmpPath) void fs.unlink(tmpPath).catch(() => {});
        releaseReservation();
        res.setHeader('Retry-After', '60');
        return res.status(429).json({ error: 'Temporary upload storage is at capacity. Try again shortly.' });
      }
      next();
    });
  };
}

async function moveUploadedFile(tmpPath: string, destAbs: string): Promise<void> {
  await fs.mkdir(path.dirname(destAbs), { recursive: true });
  try {
    await fs.rename(tmpPath, destAbs);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EXDEV') {
      await fs.copyFile(tmpPath, destAbs);
      await fs.unlink(tmpPath).catch(() => {});
    } else {
      throw err;
    }
  }
}

interface ChunkUploadSession {
  id: string;
  owner: string;
  tmpPath: string;
  targetDir: string;
  safeName: string;
  totalSize: number;
  receivedBytes: number;
  analyzeApk: boolean;
  createdAt: number;
  lastActivityAt: number;
  busy: boolean;
}

const activeChunkUploads = new Map<string, ChunkUploadSession>();
const CHUNK_UPLOAD_IDLE_TTL_MS = 60 * 60 * 1000;
const CHUNK_UPLOAD_MAX_LIFETIME_MS = 6 * 60 * 60 * 1000;

function isChunkUploadExpired(session: ChunkUploadSession, now = Date.now()): boolean {
  return now - session.lastActivityAt > CHUNK_UPLOAD_IDLE_TTL_MS
    || now - session.createdAt > CHUNK_UPLOAD_MAX_LIFETIME_MS;
}

async function discardChunkUpload(session: ChunkUploadSession): Promise<void> {
  activeChunkUploads.delete(session.id);
  uploadQuota.release(session.owner, session.id);
  await fs.unlink(session.tmpPath).catch(() => {});
}

function pruneExpiredChunkUploads() {
  const now = Date.now();
  for (const session of activeChunkUploads.values()) {
    if (!session.busy && isChunkUploadExpired(session, now)) {
      void discardChunkUpload(session);
    }
  }
}

async function pruneStaleUploadTempFiles(): Promise<void> {
  try {
    const entries = await fs.readdir(UPLOAD_TMP_DIR, { withFileTypes: true });
    const now = Date.now();
    const activePaths = new Set([...activeChunkUploads.values()].map((session) => session.tmpPath));
    await Promise.all(entries.map(async (entry) => {
      if (!entry.isFile()) return;
      const filePath = path.join(UPLOAD_TMP_DIR, entry.name);
      if (activePaths.has(filePath)) return;
      try {
        const stat = await fs.lstat(filePath);
        if (now - stat.mtimeMs > CHUNK_UPLOAD_MAX_LIFETIME_MS) {
          await fs.unlink(filePath).catch(() => {});
        }
      } catch {
        // A concurrent upload may have removed the file.
      }
    }));
  } catch {
    // The temporary directory may be unavailable during shutdown.
  }
}

setInterval(pruneExpiredChunkUploads, 60_000).unref();
setInterval(() => { void pruneStaleUploadTempFiles(); }, 60 * 60 * 1000).unref();
void pruneStaleUploadTempFiles();

function handleApiError(res: express.Response, err: unknown, fallbackStatus = 400) {
  const message = err instanceof Error ? err.message : String(err);
  const errorStatus = err && typeof err === 'object' && 'status' in err
    ? Number((err as { status?: unknown }).status)
    : NaN;
  const status = Number.isInteger(errorStatus) && errorStatus >= 400 && errorStatus <= 599
    ? errorStatus
    : fallbackStatus;
  res.status(status).json({ error: message });
}

// ============================================================================
// OVERVIEW & SYSTEM CAPABILITIES
// ============================================================================
app.get('/api/overview', async (_req, res) => {
  try {
    await ensureWorkspaceInitialized();
    const [stats, storage, runtimes] = await Promise.all([
      getWorkspaceOverviewStats(),
      analyzeStorage(),
      detectHostRuntimes(),
    ]);
    res.json({
      stats,
      storage,
      runtimes,
      executionHistory: getExecutionHistory().slice(0, 6),
      activeModel: getSelectedModel(),
      apiKeyConfigured: Boolean(process.env.GEMINI_API_KEY),
    });
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

// ============================================================================
// FILE MANAGER & HEX EDITOR ROUTES
// ============================================================================
app.get('/api/files/list', async (req, res) => {
  try {
    const dir = await listDirectory(String(req.query.path ?? ''), {
      showHidden: req.query.hidden === 'true',
      sortBy: (req.query.sortBy as 'name' | 'size' | 'modified') || 'name',
      sortDir: (req.query.sortDir as 'asc' | 'desc') || 'asc',
      filter: req.query.filter ? String(req.query.filter) : undefined,
    });
    res.json(dir);
  } catch (err) {
    handleApiError(res, err);
  }
});

app.get('/api/files/read', async (req, res) => {
  try {
    const result = await readTextFile(String(req.query.path ?? ''));
    res.json(result);
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/files/write', async (req, res) => {
  try {
    const { path: filePath, content } = req.body as { path?: string; content?: string };
    if (!filePath || typeof content !== 'string') {
      return res.status(400).json({ error: 'path and string content are required' });
    }
    const result = await writeTextFile(filePath, content);
    res.json(result);
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/files/create', async (req, res) => {
  try {
    const { parentPath, name, type, content } = req.body as {
      parentPath?: string;
      name?: string;
      type?: 'file' | 'folder';
      content?: string;
    };
    const created = await createEntry(parentPath ?? '', name ?? '', type ?? 'file', content ?? '');
    res.json({ path: created });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/files/rename', async (req, res) => {
  try {
    const { path: targetPath, newName } = req.body as { path?: string; newName?: string };
    const renamed = await renameEntry(targetPath ?? '', newName ?? '');
    res.json({ path: renamed });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/files/transfer', async (req, res) => {
  try {
    const { sourcePath, destDir, mode } = req.body as {
      sourcePath?: string;
      destDir?: string;
      mode?: 'copy' | 'move';
    };
    const result = await copyOrMoveEntry(sourcePath ?? '', destDir ?? '', mode === 'move' ? 'move' : 'copy');
    res.json({ path: result });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/files/delete', async (req, res) => {
  try {
    const { path: targetPath, permanent } = req.body as { path?: string; permanent?: boolean };
    const result = await deleteToRecycleBin(targetPath ?? '', Boolean(permanent));
    res.json(result);
  } catch (err) {
    handleApiError(res, err);
  }
});

app.get('/api/files/properties', async (req, res) => {
  try {
    const props = await getFileProperties(String(req.query.path ?? ''));
    res.json(props);
  } catch (err) {
    handleApiError(res, err);
  }
});

app.get('/api/files/search', async (req, res) => {
  try {
    const q = String(req.query.q ?? '').trim();
    if (!q) return res.json({ matches: [] });
    const matches = await searchWorkspace(q, String(req.query.path ?? ''), req.query.content === 'true');
    res.json({ matches });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.get('/api/files/hex', async (req, res) => {
  try {
    const offset = Number(req.query.offset ?? 0) || 0;
    const length = Number(req.query.length ?? 512) || 512;
    const slice = await readHexSlice(String(req.query.path ?? ''), offset, length);
    res.json(slice);
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/files/hex/patch', async (req, res) => {
  try {
    const { path: filePath, offset, bytes } = req.body as { path?: string; offset?: number; bytes?: number[] };
    if (!filePath || !Array.isArray(bytes)) {
      return res.status(400).json({ error: 'path and bytes array required' });
    }
    const result = await patchHexBytes(filePath, Number(offset ?? 0), bytes);
    res.json(result);
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/files/compare', async (req, res) => {
  try {
    const { leftPath, rightPath } = req.body as { leftPath?: string; rightPath?: string };
    const [left, right] = await Promise.all([readTextFile(leftPath ?? ''), readTextFile(rightPath ?? '')]);
    const unifiedDiff = createTwoFilesPatch(left.path, right.path, left.content, right.content, 'Left', 'Right');
    res.json({ left, right, unifiedDiff });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/files/upload', uploadRateLimit('multipart', 6), withMultipartUpload('file'), async (req, res) => {
  const tmpPath = req.file?.path;
  try {
    if (!req.file || !tmpPath) return res.status(400).json({ error: 'No file uploaded' });
    const targetDir = String(req.body.targetDir ?? 'projects');
    const safeName = path.basename(req.file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 180) || 'upload.bin';
    const destAbs = resolveSafePath(path.posix.join(targetDir, safeName));
    await moveUploadedFile(tmpPath, destAbs);
    res.json({ path: toRelativeWorkspacePath(destAbs), size: req.file.size });
  } catch (err) {
    if (tmpPath) await fs.unlink(tmpPath).catch(() => {});
    handleApiError(res, err);
  }
});

// Chunked streaming uploads accept bounded 4 MiB pieces and bind each session to the verified owner.
app.post('/api/uploads/init', uploadRateLimit('init', 12), async (req, res) => {
  const owner = getAuthenticatedUploadOwner(res);
  if (!owner) return res.status(401).json({ error: 'A verified user session is required.' });

  try {
    pruneExpiredChunkUploads();
    const { filename, targetDir, totalSize, analyzeApk } = req.body as {
      filename?: string;
      targetDir?: string;
      totalSize?: number;
      analyzeApk?: boolean;
    };
    if (typeof filename !== 'string' || !filename.trim()) {
      return res.status(400).json({ error: 'filename is required' });
    }
    if (filename.length > 1024) {
      return res.status(400).json({ error: 'filename is too long.' });
    }
    if (!Number.isSafeInteger(totalSize) || (totalSize as number) < 0) {
      return res.status(400).json({ error: 'totalSize must be a non-negative safe integer.' });
    }
    if ((totalSize as number) > MAX_UPLOAD_BYTES) {
      return res.status(413).json({ error: 'File exceeds the 2 GB maximum upload limit.' });
    }
    if (targetDir !== undefined && (typeof targetDir !== 'string' || targetDir.length > 2048)) {
      return res.status(400).json({ error: 'targetDir must be a valid workspace path.' });
    }
    if (analyzeApk !== undefined && typeof analyzeApk !== 'boolean') {
      return res.status(400).json({ error: 'analyzeApk must be a boolean.' });
    }

    await ensureWorkspaceInitialized();
    const rawSafe = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 180) || 'upload.bin';
    const shouldAnalyzeApk = analyzeApk === true;
    const safeName = shouldAnalyzeApk && !/\.(apk|apks|xapk|zip)$/i.test(rawSafe) ? rawSafe + '.apk' : rawSafe;
    const resolvedTargetDir = shouldAnalyzeApk ? 'apks' : String(targetDir ?? 'projects');
    resolveSafePath(path.posix.join(resolvedTargetDir, safeName));

    const uploadId = randomUUID();
    const tmpPath = path.join(UPLOAD_TMP_DIR, uploadId + '_' + safeName);
    if (!uploadQuota.reserve(owner, uploadId, totalSize as number)) {
      res.setHeader('Retry-After', '60');
      return res.status(429).json({ error: 'Temporary upload storage is at capacity. Try again shortly.' });
    }

    try {
      await fs.writeFile(tmpPath, Buffer.alloc(0), { flag: 'wx' });
    } catch (error) {
      uploadQuota.release(owner, uploadId);
      throw error;
    }

    const now = Date.now();
    activeChunkUploads.set(uploadId, {
      id: uploadId,
      owner,
      tmpPath,
      targetDir: resolvedTargetDir,
      safeName,
      totalSize: totalSize as number,
      receivedBytes: 0,
      analyzeApk: shouldAnalyzeApk,
      createdAt: now,
      lastActivityAt: now,
      busy: false,
    });
    res.json({ uploadId, chunkSize: CHUNK_UPLOAD_BYTES });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post(
  '/api/uploads/chunk',
  uploadRateLimit('chunk', 180),
  express.raw({ type: 'application/octet-stream', limit: CHUNK_UPLOAD_BYTES }),
  async (req, res) => {
    const owner = getAuthenticatedUploadOwner(res);
    if (!owner) return res.status(401).json({ error: 'A verified user session is required.' });

    const uploadId = typeof req.query.uploadId === 'string' ? req.query.uploadId : '';
    if (!uploadId || uploadId.length > 64) {
      return res.status(400).json({ error: 'A valid uploadId is required.' });
    }
    const session = activeChunkUploads.get(uploadId);
    if (!session || session.owner !== owner) {
      return res.status(404).json({ error: 'Upload session not found or expired.' });
    }
    if (session.busy) return res.status(409).json({ error: 'Another operation is already using this upload session.' });
    if (isChunkUploadExpired(session)) {
      await discardChunkUpload(session);
      return res.status(404).json({ error: 'Upload session not found or expired.' });
    }

    const chunk = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (chunk.length === 0) return res.status(400).json({ error: 'Chunk must contain data.' });
    if (session.receivedBytes + chunk.length > session.totalSize) {
      await discardChunkUpload(session);
      return res.status(413).json({ error: 'Chunk data exceeds the declared upload size.' });
    }

    session.busy = true;
    const previousSize = session.receivedBytes;
    try {
      const currentStat = await fs.stat(session.tmpPath);
      if (!currentStat.isFile() || currentStat.size !== previousSize) {
        await discardChunkUpload(session);
        return res.status(409).json({ error: 'Upload session contents changed unexpectedly.' });
      }

      await fs.appendFile(session.tmpPath, chunk);
      session.receivedBytes += chunk.length;
      session.lastActivityAt = Date.now();
      res.json({ uploadId, receivedBytes: session.receivedBytes });
    } catch (err) {
      await fs.truncate(session.tmpPath, previousSize).catch(() => {});
      handleApiError(res, err);
    } finally {
      session.busy = false;
    }
  },
);

app.post('/api/uploads/complete', uploadRateLimit('complete', 20), async (req, res) => {
  const owner = getAuthenticatedUploadOwner(res);
  if (!owner) return res.status(401).json({ error: 'A verified user session is required.' });

  const uploadId = typeof req.body?.uploadId === 'string' ? req.body.uploadId : '';
  if (!uploadId || uploadId.length > 64) return res.status(400).json({ error: 'A valid uploadId is required.' });
  const session = activeChunkUploads.get(uploadId);
  if (!session || session.owner !== owner) {
    return res.status(404).json({ error: 'Upload session not found or expired.' });
  }
  if (session.busy) return res.status(409).json({ error: 'Another operation is already using this upload session.' });
  if (isChunkUploadExpired(session)) {
    await discardChunkUpload(session);
    return res.status(404).json({ error: 'Upload session not found or expired.' });
  }
  if (session.receivedBytes !== session.totalSize) {
    return res.status(409).json({
      error: 'Upload is incomplete.',
      expectedBytes: session.totalSize,
      receivedBytes: session.receivedBytes,
    });
  }

  session.busy = true;
  try {
    const tmpStat = await fs.stat(session.tmpPath);
    if (!tmpStat.isFile() || tmpStat.size !== session.totalSize) {
      await discardChunkUpload(session);
      return res.status(409).json({ error: 'Upload session contents changed unexpectedly.' });
    }

    const destAbs = resolveSafePath(path.posix.join(session.targetDir, session.safeName));
    await moveUploadedFile(session.tmpPath, destAbs);
    activeChunkUploads.delete(session.id);
    uploadQuota.release(session.owner, session.id);

    const rel = toRelativeWorkspacePath(destAbs);
    const stat = await fs.stat(destAbs);
    if (session.analyzeApk) {
      const report = await analyzeApkFile(rel);
      return res.json({ path: rel, size: stat.size, report });
    }
    return res.json({ path: rel, size: stat.size });
  } catch (err) {
    await discardChunkUpload(session);
    handleApiError(res, err);
  } finally {
    session.busy = false;
  }
});

app.post('/api/uploads/abort', uploadRateLimit('abort', 20), async (req, res) => {
  const owner = getAuthenticatedUploadOwner(res);
  if (!owner) return res.status(401).json({ error: 'A verified user session is required.' });

  const uploadId = typeof req.body?.uploadId === 'string' ? req.body.uploadId : '';
  if (!uploadId || uploadId.length > 64) return res.status(400).json({ error: 'A valid uploadId is required.' });
  const session = activeChunkUploads.get(uploadId);
  if (session && session.owner === owner) {
    if (session.busy) {
      return res.status(409).json({ error: 'Another operation is already using this upload session.' });
    }
    await discardChunkUpload(session);
  }
  res.json({ ok: true });
});

app.get('/api/files/download', async (req, res) => {
  try {
    const abs = resolveSafePath(String(req.query.path ?? ''));
    const stat = await fs.stat(abs);
    if (stat.isDirectory()) {
      return res.status(400).json({ error: 'Cannot download a directory directly; create a ZIP archive first.' });
    }
    res.download(abs);
  } catch (err) {
    handleApiError(res, err);
  }
});

app.get('/api/recycle-bin', async (_req, res) => {
  try {
    res.json({ entries: await listRecycleBin() });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/recycle-bin/restore', async (req, res) => {
  try {
    const restored = await restoreFromRecycleBin(String(req.body.id ?? ''));
    res.json({ restoredPath: restored });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/recycle-bin/purge', async (req, res) => {
  try {
    await purgeRecycleBin(req.body.id ? String(req.body.id) : undefined);
    res.json({ ok: true });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.get('/api/storage/analyze', async (_req, res) => {
  try {
    res.json(await analyzeStorage());
  } catch (err) {
    handleApiError(res, err);
  }
});

// Safe Live Web Preview static route for workspace HTML/CSS/JS projects
app.get('/api/preview/{*filePath}', async (req, res) => {
  try {
    const rawParam = (req.params as Record<string, string | string[]>).filePath;
    const rel = Array.isArray(rawParam) ? rawParam.join('/') : String(rawParam ?? '');
    let abs = resolveSafePath(rel);
    const stat = await fs.stat(abs);
    if (stat.isDirectory()) {
      abs = resolveSafePath(path.posix.join(rel, 'index.html'));
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'unsafe-inline' data: blob:; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts",
    );
    res.sendFile(abs);
  } catch (err) {
    handleApiError(res, err, 404);
  }
});

// ============================================================================
// CHECKPOINTS & PROJECT LAB ROUTES
// ============================================================================
app.get('/api/checkpoints', async (_req, res) => {
  try {
    res.json({ checkpoints: await listCheckpoints() });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/checkpoints', async (req, res) => {
  try {
    const { projectPath, label, description } = req.body as {
      projectPath?: string;
      label?: string;
      description?: string;
    };
    const cp = await createCheckpoint(projectPath ?? 'projects', label || 'Manual Checkpoint', description || '');
    res.json({ checkpoint: cp });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/checkpoints/rollback', async (req, res) => {
  try {
    const cp = await rollbackCheckpoint(String(req.body.checkpointId ?? ''));
    res.json({ checkpoint: cp });
  } catch (err) {
    handleApiError(res, err);
  }
});

// ============================================================================
// ARCHIVE MANAGER ROUTES
// ============================================================================
app.get('/api/archives/formats', (_req, res) => {
  res.json({ formats: ARCHIVE_FORMAT_SUPPORT });
});

app.get('/api/archives/inspect', async (req, res) => {
  try {
    const inspection = await inspectArchive(String(req.query.path ?? ''));
    res.json(inspection);
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/archives/extract', async (req, res) => {
  try {
    const { archivePath, destDir } = req.body as { archivePath?: string; destDir?: string };
    const result = await extractArchive(archivePath ?? '', destDir ?? 'projects/extracted');
    res.json(result);
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/archives/create', async (req, res) => {
  try {
    const { sourcePaths, outputPath, level } = req.body as {
      sourcePaths?: string[];
      outputPath?: string;
      level?: 0 | 1 | 6 | 9;
    };
    if (!Array.isArray(sourcePaths) || sourcePaths.length === 0 || !outputPath) {
      return res.status(400).json({ error: 'sourcePaths array and outputPath are required' });
    }
    const result = await createZipArchive(sourcePaths, outputPath, level ?? 6);
    res.json(result);
  } catch (err) {
    handleApiError(res, err);
  }
});

// ============================================================================
// APK WORKSHOP & INTERACTIVE TAP-TO-CODE STUDIO ROUTES
// ============================================================================
app.get('/api/apk/list', async (_req, res) => {
  try {
    res.json({ apks: await listWorkspaceApks() });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/apk/upload', uploadRateLimit('multipart', 6), withMultipartUpload('apk'), async (req, res) => {
  const tmpPath = req.file?.path;
  try {
    if (!req.file || !tmpPath) return res.status(400).json({ error: 'No APK file uploaded' });
    await ensureWorkspaceInitialized();
    const safeName = path.basename(req.file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 180) || 'upload.bin';
    const finalName = /\.(apk|apks|xapk|zip)$/i.test(safeName) ? safeName : safeName + '.apk';
    const destAbs = path.join(APKS_DIR, finalName);
    await moveUploadedFile(tmpPath, destAbs);
    const rel = toRelativeWorkspacePath(destAbs);
    const report = await analyzeApkFile(rel);
    res.json({ path: rel, report });
  } catch (err) {
    if (tmpPath) await fs.unlink(tmpPath).catch(() => {});
    handleApiError(res, err);
  }
});
app.post('/api/apk/analyze', async (req, res) => {
  try {
    const apkPath = String(req.body.apkPath ?? '');
    const report = await analyzeApkFile(apkPath);
    res.json({ report });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.get('/api/apk/entry', async (req, res) => {
  try {
    const apkPath = String(req.query.apkPath ?? '');
    const entryPath = String(req.query.entryPath ?? '');
    if (!apkPath || !entryPath) {
      return res.status(400).json({ error: 'apkPath and entryPath are required' });
    }
    const result = await readApkEntryContent(apkPath, entryPath);
    res.json(result);
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/apk/trace', async (req, res) => {
  try {
    const { apkId, layoutFile, nodeId, apkPath } = req.body as {
      apkId?: string;
      layoutFile?: string;
      nodeId?: string;
      apkPath?: string;
    };
    const trace = await traceLayoutElementToCodeAsync(apkId ?? '', layoutFile ?? '', nodeId ?? '', apkPath);
    res.json({ trace });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/apk/repackage', async (req, res) => {
  try {
    const { apkId, modifications, signerAlias, resourceOverrides, apkPath } = req.body as {
      apkId?: string;
      modifications?: { entryPath: string; content: string; encoding?: 'utf8' | 'axml' }[];
      signerAlias?: string;
      resourceOverrides?: Record<string, string>;
      apkPath?: string;
    };
    const result = await repackageAndSignApk(
      apkId ?? '',
      modifications ?? [],
      signerAlias || 'aimanager-dev-key',
      resourceOverrides,
      apkPath,
    );
    res.json(result);
  } catch (err) {
    handleApiError(res, err);
  }
});

// ============================================================================
// EXECUTION ENGINE, BUILD CENTER & TERMINAL ROUTES
// ============================================================================
app.get('/api/runtimes', async (req, res) => {
  try {
    const runtimes = await detectHostRuntimes(req.query.refresh === 'true');
    res.json({ runtimes, history: getExecutionHistory() });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/execute/file', async (req, res) => {
  try {
    const result = await executeWorkspaceFile(String(req.body.filePath ?? ''));
    res.json({ result });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/terminal/run', async (req, res) => {
  try {
    const { command, cwd } = req.body as { command?: string; cwd?: string };
    const result = await runConfinedTerminalCommand(command ?? '', cwd ?? '');
    res.json({ result });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.get('/api/build/inspect', async (req, res) => {
  try {
    const target = String(req.query.path ?? '').trim() || 'projects';
    const info = await inspectProjectBuildCapabilities(target);
    res.json(info);
  } catch (err) {
    handleApiError(res, err);
  }
});

// ============================================================================
// GEMINI AI AGENT, MODEL VERIFICATION, AUDITS & LIVE CHANGE VIEW ROUTES
// ============================================================================
app.get('/api/gemini/status', async (req, res) => {
  try {
    const model = req.query.model ? String(req.query.model) : getSelectedModel();
    const force = String(req.query.force ?? '') === 'true';
    const status = await checkModelAvailability(model, force);
    res.json(status);
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

app.post('/api/gemini/model', (req, res) => {
  try {
    const updated = setSelectedModel(String(req.body.model ?? ''));
    res.json({ activeModel: updated });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/gemini/chat', async (req, res) => {
  try {
    const { prompt, history, activeContext } = req.body as {
      prompt?: string;
      history?: { role: 'user' | 'assistant'; content: string }[];
      activeContext?: AgentActiveContext;
    };
    if (!prompt?.trim()) return res.status(400).json({ error: 'Prompt is required' });
    const sessionId = typeof req.cookies?.[OAUTH_SESSION_COOKIE] === 'string' ? req.cookies[OAUTH_SESSION_COOKIE] : null;
    const ghSession = getSessionEntry(sessionId);
    // Strip any client-supplied githubAccessToken and inject strictly from HttpOnly server session
    const sanitizedContext: AgentActiveContext = {
      ...(activeContext ?? {}),
      githubAccessToken: ghSession?.accessToken ?? null,
      githubConnectedLogin: ghSession?.user?.login ?? null,
    };
    const result = await runGeminiAgentTurn({ prompt, history, activeContext: sanitizedContext });
    res.json(result);
  } catch (err) {
    handleApiError(res, err, 502);
  }
});

app.post('/api/gemini/audit', async (req, res) => {
  try {
    const { targetPath, apkSnapshot } = req.body as {
      targetPath?: string;
      apkSnapshot?: CompactApkAiSnapshot | null;
    };
    const resolvedTarget = String(targetPath ?? '').trim() || 'projects';
    const report = await runStructuredProjectAudit(resolvedTarget, apkSnapshot ?? null);
    res.json({ report });
  } catch (err) {
    handleApiError(res, err, 502);
  }
});

app.get('/api/gemini/project-index', async (req, res) => {
  try {
    const projectPath = String(req.query.path ?? 'projects');
    const refresh = req.query.refresh === 'true';
    const index = await buildProjectIndex(projectPath, refresh);
    res.json({ index });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/gemini/repair', async (req, res) => {
  try {
    const { filePath, errorContext } = req.body as { filePath?: string; errorContext?: string };
    if (!filePath?.trim()) return res.status(400).json({ error: 'filePath is required' });
    const result = await runAutoDebugRepair({ filePath: filePath.trim(), errorContext });
    res.json(result);
  } catch (err) {
    handleApiError(res, err, 502);
  }
});

app.get('/api/gemini/audits', (_req, res) => {
  res.json({ audits: listAuditReports() });
});

app.get('/api/patches', async (_req, res) => {
  try {
    res.json({ patches: await listStagedPatchesWithConflictCheck() });
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

app.post('/api/patches/stage', async (req, res) => {
  try {
    const { filePath, modifiedContent, title, explanation, source } = req.body as {
      filePath?: string;
      modifiedContent?: string;
      title?: string;
      explanation?: string;
      source?: 'gemini-agent' | 'apk-studio' | 'manual';
    };
    if (!filePath || typeof modifiedContent !== 'string') {
      return res.status(400).json({ error: 'filePath and modifiedContent are required' });
    }
    const patch = await createStagedPatch({
      filePath,
      modifiedContent,
      title: title || `Edit ${path.basename(filePath)}`,
      explanation: explanation || 'Staged in isolated working copy for review.',
      source: source || 'manual',
    });
    res.json({ patch });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/patches/:id/:action', async (req, res) => {
  try {
    const action = req.params.action as 'apply' | 'reject' | 'revert';
    if (!['apply', 'reject', 'revert'].includes(action)) {
      return res.status(400).json({ error: 'Invalid patch action' });
    }
    const force = Boolean((req.body as { force?: boolean } | undefined)?.force);
    const result = await resolveStagedPatch(req.params.id, action, force);
    res.json(result);
  } catch (err) {
    handleApiError(res, err);
  }
});

// ============================================================================
// GITHUB OAUTH 2.0 & PUBLIC / CONNECTED REPOSITORY ROUTES
// ============================================================================
app.get(['/api/auth/github/url', '/api/auth/url'], (_req, res) => {
  try {
    const configured = isGitHubOAuthConfigured();
    const redirectUri = getRedirectUri();
    if (!configured) {
      return res.json({
        configured: false,
        redirectUri,
        url: null,
        message: 'Add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in Settings -> Secrets to enable GitHub sign-in.',
      });
    }
    const { state, nonce } = createOAuthState();
    res.cookie(OAUTH_NONCE_COOKIE, nonce, {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      path: '/auth/callback',
      maxAge: 10 * 60 * 1000,
    });
    const url = buildGitHubAuthorizeUrl(state);
    res.json({ configured: true, redirectUri, url });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
  const errorParam = typeof req.query.error === 'string' ? req.query.error : '';
  const errorDesc = typeof req.query.error_description === 'string' ? req.query.error_description : '';
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const nonceCookie = typeof req.cookies?.[OAUTH_NONCE_COOKIE] === 'string' ? req.cookies[OAUTH_NONCE_COOKIE] : '';

  res.clearCookie(OAUTH_NONCE_COOKIE, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    path: '/auth/callback',
  });

  if (errorParam) {
    return res
      .status(200)
      .type('html')
      .send(renderOAuthCallbackHtml({ type: 'GITHUB_AUTH_ERROR', message: errorDesc || errorParam }));
  }

  if (!code || !consumeOAuthState(state, nonceCookie)) {
    return res
      .status(200)
      .type('html')
      .send(
        renderOAuthCallbackHtml({
          type: 'GITHUB_AUTH_ERROR',
          message: 'OAuth state validation failed or expired. Please try connecting GitHub again.',
        }),
      );
  }

  try {
    const { accessToken, scope } = await exchangeGitHubCodeForToken(code);
    const user = await getGitHubUserProfile(accessToken);
    const sessionId = saveSessionToken(accessToken, scope, user);
    res.cookie(OAUTH_SESSION_COOKIE, sessionId, {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      path: '/',
      maxAge: 24 * 60 * 60 * 1000,
    });
    return res
      .status(200)
      .type('html')
      .send(renderOAuthCallbackHtml({ type: 'GITHUB_AUTH_SUCCESS', login: user.login }));
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'GitHub token exchange failed.';
    return res
      .status(200)
      .type('html')
      .send(renderOAuthCallbackHtml({ type: 'GITHUB_AUTH_ERROR', message: msg }));
  }
});

app.get('/api/auth/github/status', async (req, res) => {
  try {
    const configured = isGitHubOAuthConfigured();
    const redirectUri = getRedirectUri();
    const sessionId = typeof req.cookies?.[OAUTH_SESSION_COOKIE] === 'string' ? req.cookies[OAUTH_SESSION_COOKIE] : null;
    const entry = getSessionEntry(sessionId);
    if (!entry) {
      return res.json({ connected: false, configured, redirectUri, user: null });
    }
    let user = entry.user ?? null;
    if (!user) {
      try {
        user = await getGitHubUserProfile(entry.accessToken);
        entry.user = user;
      } catch {
        deleteSessionToken(sessionId);
        return res.json({ connected: false, configured, redirectUri, user: null });
      }
    }
    res.json({ connected: true, configured, redirectUri, user });
  } catch (err) {
    handleApiError(res, err, 500);
  }
});

app.post('/api/auth/github/logout', (req, res) => {
  const sessionId = typeof req.cookies?.[OAUTH_SESSION_COOKIE] === 'string' ? req.cookies[OAUTH_SESSION_COOKIE] : null;
  deleteSessionToken(sessionId);
  res.clearCookie(OAUTH_SESSION_COOKIE, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    path: '/',
  });
  res.json({ ok: true });
});

app.get('/api/git/my-repos', async (req, res) => {
  try {
    const sessionId = typeof req.cookies?.[OAUTH_SESSION_COOKIE] === 'string' ? req.cookies[OAUTH_SESSION_COOKIE] : null;
    const token = getSessionToken(sessionId);
    if (!token) {
      return res.status(401).json({ error: 'Not signed in to GitHub.' });
    }
    const repos = await listUserGitHubRepos(token, Number(req.query.limit) || 40);
    res.json({ repos });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.get('/api/git/search', async (req, res) => {
  try {
    const q = String(req.query.q ?? '').trim();
    const limit = Number(req.query.limit) || 15;
    const sessionId = typeof req.cookies?.[OAUTH_SESSION_COOKIE] === 'string' ? req.cookies[OAUTH_SESSION_COOKIE] : null;
    const token = getSessionToken(sessionId);
    const found = await searchPublicGitHubRepos(q, token, limit);
    res.json(found);
  } catch (err) {
    handleApiError(res, err);
  }
});

app.get('/api/git/repo', async (req, res) => {
  try {
    const repo = String(req.query.repo ?? '').trim();
    const dirPath = String(req.query.path ?? '').trim();
    const ref = req.query.ref ? String(req.query.ref).trim() : undefined;
    const sessionId = typeof req.cookies?.[OAUTH_SESSION_COOKIE] === 'string' ? req.cookies[OAUTH_SESSION_COOKIE] : null;
    const token = getSessionToken(sessionId);
    const data = await inspectGitHubRepo(repo, { dirPath, ref, accessToken: token });
    res.json(data);
  } catch (err) {
    handleApiError(res, err);
  }
});

app.get('/api/git/file', async (req, res) => {
  try {
    const repo = String(req.query.repo ?? '').trim();
    const filePath = String(req.query.path ?? '').trim();
    const ref = req.query.ref ? String(req.query.ref).trim() : undefined;
    const sessionId = typeof req.cookies?.[OAUTH_SESSION_COOKIE] === 'string' ? req.cookies[OAUTH_SESSION_COOKIE] : null;
    const token = getSessionToken(sessionId);
    const data = await readGitHubRepoFile(repo, filePath, { ref, accessToken: token });
    res.json(data);
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/git/import', async (req, res) => {
  try {
    const sessionId = typeof req.cookies?.[OAUTH_SESSION_COOKIE] === 'string' ? req.cookies[OAUTH_SESSION_COOKIE] : null;
    if (sessionId && !isAllowedRequestOrigin(req.headers.origin)) {
      return res.status(403).json({ error: 'Forbidden origin for authenticated Git import.' });
    }
    const token = getSessionToken(sessionId);
    const { repo, ref } = req.body as { repo?: string; ref?: string };
    const imported = await importGitHubRepoToWorkspace(String(repo ?? ''), {
      ref: ref?.trim() || undefined,
      accessToken: token,
    });
    res.json(imported);
  } catch (err) {
    handleApiError(res, err);
  }
});

// Clean JSON error handler for Multer upload limits and malformed API payloads
app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (!req.path.startsWith('/api/')) return next(err);
  if (err instanceof multer.MulterError) {
    return res.status(413).json({ error: `Upload error: ${err.message}` });
  }
  handleApiError(res, err, 400);
});

// ============================================================================
// SERVER STARTUP (VITE MIDDLEWARE IN DEV / STATIC IN PROD)
// ============================================================================
async function startServer() {
  await ensureWorkspaceInitialized();

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('{*path}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Keep the backend reachable only from the local machine until API authorization
  // and isolated execution pass their security gates.
  const httpServer = app.listen(PORT, '127.0.0.1', () => {
    console.log(`AI Manager workstation listening on http://127.0.0.1:${PORT}`);
  });
  httpServer.requestTimeout = 30 * 60 * 1000;
  httpServer.headersTimeout = 120_000;
}

startServer().catch((err) => {
  console.error('Failed to start AI Manager server:', err);
  process.exit(1);
});
