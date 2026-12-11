import fs from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  CheckpointRecord,
  FileEntry,
  FileProperties,
  RecycleBinEntry,
  StorageBreakdown,
} from '../../src/types/workstation';

export const WORKSPACE_ROOT = path.resolve(process.cwd(), 'workspace');
export const PROJECTS_DIR = path.join(WORKSPACE_ROOT, 'projects');
export const APKS_DIR = path.join(WORKSPACE_ROOT, 'apks');
export const WORKING_COPIES_DIR = path.join(WORKSPACE_ROOT, 'working_copies');
export const CHECKPOINTS_DIR = path.join(WORKSPACE_ROOT, 'checkpoints');
export const RECYCLE_BIN_DIR = path.join(WORKSPACE_ROOT, 'recycle_bin');

const ARCHIVE_EXTS = new Set(['.zip', '.tar', '.gz', '.tgz', '.jar', '.aab', '.apks', '.xapk', '.7z', '.rar']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico', '.svg']);
const CODE_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.kt', '.kts', '.java', '.xml', '.smali',
  '.html', '.htm', '.css', '.scss', '.json', '.jsonc', '.yaml', '.yml', '.toml', '.sql', '.sh',
  '.c', '.cpp', '.h', '.hpp', '.rs', '.go', '.dart', '.cs', '.swift', '.gradle', '.pro', '.md',
]);
const BINARY_EXTS = new Set(['.apk', '.dex', '.arsc', '.so', '.bin', '.exe', '.dll', '.pdf', '.mp3', '.mp4', '.wasm', '.class', '.zip', '.gz', '.png', '.jpg', '.jpeg']);

/**
 * Strictly resolves a workspace-relative path and guarantees it stays inside WORKSPACE_ROOT.
 */
function lstatIfPresent(absolutePath: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(absolutePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

function assertNoSymlinkComponents(absolutePath: string, allowFinalSymlink: boolean): void {
  const rootStat = lstatIfPresent(WORKSPACE_ROOT);
  if (rootStat?.isSymbolicLink()) {
    throw new Error('Workspace root cannot be a symbolic link.');
  }

  const relative = path.relative(WORKSPACE_ROOT, absolutePath);
  if (!relative) return;

  const components = relative.split(path.sep).filter(Boolean);
  let current = WORKSPACE_ROOT;
  for (let index = 0; index < components.length; index += 1) {
    current = path.join(current, components[index]);
    const stat = lstatIfPresent(current);
    const isAllowedFinalLink = allowFinalSymlink && index === components.length - 1;
    if (stat?.isSymbolicLink() && !isAllowedFinalLink) {
      throw new Error('Symbolic link traversal is blocked inside the workspace.');
    }
  }
}

/**
 * Resolves a workspace-relative path and rejects existing symbolic-link components.
 * The final link may be allowed only for operations that act on the link itself.
 */
export function resolveSafePath(
  relativePath: string,
  options: { allowFinalSymlink?: boolean } = {},
): string {
  const cleaned = (relativePath || '').replace(/^\/+/, '').replace(/\\/g, '/');
  const resolved = path.resolve(WORKSPACE_ROOT, cleaned);
  if (resolved !== WORKSPACE_ROOT && !resolved.startsWith(WORKSPACE_ROOT + path.sep)) {
    throw new Error(`Path traversal blocked: "${relativePath}" escapes workspace root.`);
  }
  assertNoSymlinkComponents(resolved, options.allowFinalSymlink === true);
  return resolved;
}
export function toRelativeWorkspacePath(absolutePath: string): string {
  const rel = path.relative(WORKSPACE_ROOT, absolutePath).replace(/\\/g, '/');
  return rel === '' ? '/' : rel;
}

export function classifyMimeCategory(name: string, isDirectory: boolean): FileEntry['mimeCategory'] {
  if (isDirectory) return 'folder';
  const ext = path.extname(name).toLowerCase();
  if (ext === '.apk') return 'apk';
  if (ARCHIVE_EXTS.has(ext)) return 'archive';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (CODE_EXTS.has(ext)) return 'code';
  if (BINARY_EXTS.has(ext)) return 'binary';
  return 'text';
}

export function formatPermissions(mode: number, isDirectory: boolean): string {
  const prefix = isDirectory ? 'd' : '-';
  const perms = [
    (mode & 0o400) ? 'r' : '-',
    (mode & 0o200) ? 'w' : '-',
    (mode & 0o100) ? 'x' : '-',
    (mode & 0o040) ? 'r' : '-',
    (mode & 0o020) ? 'w' : '-',
    (mode & 0o010) ? 'x' : '-',
    (mode & 0o004) ? 'r' : '-',
    (mode & 0o002) ? 'w' : '-',
    (mode & 0o001) ? 'x' : '-',
  ];
  return prefix + perms.join('');
}

export async function ensureWorkspaceInitialized(): Promise<void> {
  if (lstatIfPresent(WORKSPACE_ROOT)?.isSymbolicLink()) {
    throw new Error('Workspace root cannot be a symbolic link.');
  }

  await fs.mkdir(WORKSPACE_ROOT, { recursive: true });
  for (const relativePath of [
    'projects',
    'apks',
    'archives',
    'working_copies',
    'checkpoints',
    'recycle_bin',
  ]) {
    await fs.mkdir(resolveSafePath(relativePath), { recursive: true });
  }
}

export async function listDirectory(
  relativePath = '',
  options: { showHidden?: boolean; sortBy?: 'name' | 'size' | 'modified'; sortDir?: 'asc' | 'desc'; filter?: string } = {},
): Promise<{ path: string; parentPath: string | null; entries: FileEntry[] }> {
  await ensureWorkspaceInitialized();
  const absDir = resolveSafePath(relativePath);
  const stat = await fs.stat(absDir);
  if (!stat.isDirectory()) {
    throw new Error(`Not a directory: ${relativePath}`);
  }

  const dirents = await fs.readdir(absDir, { withFileTypes: true });
  const entries: FileEntry[] = [];

  for (const dirent of dirents) {
    const isHidden = dirent.name.startsWith('.');
    if (!options.showHidden && isHidden) continue;
    if (options.filter && !dirent.name.toLowerCase().includes(options.filter.toLowerCase())) continue;

    const full = path.join(absDir, dirent.name);
    let fileStat;
    try {
      fileStat = await fs.lstat(full);
    } catch {
      continue;
    }
    const isDirectory = fileStat.isDirectory();
    const isSymlink = fileStat.isSymbolicLink();
    entries.push({
      name: dirent.name,
      path: toRelativeWorkspacePath(full),
      isDirectory,
      size: isDirectory ? 0 : fileStat.size,
      modifiedAt: fileStat.mtime.toISOString(),
      extension: isDirectory ? '' : path.extname(dirent.name).toLowerCase(),
      permissions: formatPermissions(fileStat.mode, isDirectory),
      isHidden,
      isSymlink,
      mimeCategory: classifyMimeCategory(dirent.name, isDirectory),
    });
  }

  const dir = options.sortDir === 'desc' ? -1 : 1;
  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    if (options.sortBy === 'size') return (a.size - b.size) * dir;
    if (options.sortBy === 'modified') return a.modifiedAt.localeCompare(b.modifiedAt) * dir;
    return a.name.localeCompare(b.name) * dir;
  });

  const relCurrent = toRelativeWorkspacePath(absDir);
  const parentPath = relCurrent === '/' ? null : toRelativeWorkspacePath(path.dirname(absDir));

  return { path: relCurrent, parentPath, entries };
}

export async function readTextFile(relativePath: string): Promise<{ path: string; content: string; size: number; modifiedAt: string; lineEnding: 'LF' | 'CRLF'; isBinary: boolean }> {
  const abs = resolveSafePath(relativePath);
  const stat = await fs.stat(abs);
  if (stat.isDirectory()) throw new Error('Cannot read a directory as text');
  if (stat.size > 5 * 1024 * 1024) {
    throw new Error('File exceeds 5MB text editor limit; open in Hex Editor instead.');
  }
  const buf = await fs.readFile(abs);
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  const hasNullByte = sample.includes(0);
  if (hasNullByte) {
    return {
      path: toRelativeWorkspacePath(abs),
      content: '',
      size: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      lineEnding: 'LF',
      isBinary: true,
    };
  }
  const content = buf.toString('utf8');
  const lineEnding = content.includes('\r\n') ? 'CRLF' : 'LF';
  return {
    path: toRelativeWorkspacePath(abs),
    content,
    size: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    lineEnding,
    isBinary: false,
  };
}

export async function writeTextFile(relativePath: string, content: string): Promise<{ path: string; size: number; modifiedAt: string }> {
  const abs = resolveSafePath(relativePath);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content, 'utf8');
  const stat = await fs.stat(abs);
  return { path: toRelativeWorkspacePath(abs), size: stat.size, modifiedAt: stat.mtime.toISOString() };
}

export async function readHexSlice(relativePath: string, offset = 0, length = 1024): Promise<{ path: string; totalSize: number; offset: number; length: number; bytes: number[] }> {
  const abs = resolveSafePath(relativePath);
  const stat = await fs.stat(abs);
  if (stat.isDirectory()) throw new Error('Cannot inspect a directory in Hex Editor');
  const safeOffset = Math.max(0, Math.min(offset, stat.size));
  const safeLen = Math.max(0, Math.min(length, 4096, stat.size - safeOffset));
  const fh = await fs.open(abs, 'r');
  try {
    const buffer = Buffer.alloc(safeLen);
    if (safeLen > 0) {
      await fh.read(buffer, 0, safeLen, safeOffset);
    }
    return {
      path: toRelativeWorkspacePath(abs),
      totalSize: stat.size,
      offset: safeOffset,
      length: safeLen,
      bytes: Array.from(buffer),
    };
  } finally {
    await fh.close();
  }
}

export async function patchHexBytes(relativePath: string, offset: number, bytes: number[]): Promise<{ path: string; totalSize: number }> {
  const abs = resolveSafePath(relativePath);
  const stat = await fs.stat(abs);
  if (stat.isDirectory()) throw new Error('Cannot edit bytes of a directory');
  if (offset < 0 || offset > stat.size) throw new Error('Hex offset out of bounds');
  const cleanBytes = bytes.map((b) => Math.max(0, Math.min(255, Number(b) & 0xff)));
  const buf = await fs.readFile(abs);
  const patchBuf = Buffer.from(cleanBytes);
  const out = Buffer.alloc(Math.max(buf.length, offset + patchBuf.length));
  buf.copy(out, 0);
  patchBuf.copy(out, offset);
  await fs.writeFile(abs, out);
  return { path: toRelativeWorkspacePath(abs), totalSize: out.length };
}

export async function getFileProperties(relativePath: string): Promise<FileProperties> {
  const abs = resolveSafePath(relativePath, { allowFinalSymlink: true });
  const stat = await fs.lstat(abs);
  const isDirectory = stat.isDirectory();
  const isSymlink = stat.isSymbolicLink();
  let sha256 = 'N/A (directory)';
  let md5 = 'N/A (directory)';
  let lineCount: number | undefined;
  let isBinary = false;

  if (isSymlink) {
    sha256 = 'N/A (symbolic link)';
    md5 = 'N/A (symbolic link)';
    isBinary = true;
  } else if (!isDirectory && stat.size > 50 * 1024 * 1024) {
    sha256 = 'Skipped (>50 MB)';
    md5 = 'Skipped (>50 MB)';
    isBinary = true;
  } else if (!isDirectory) {
    const buf = await fs.readFile(abs);
    sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    md5 = crypto.createHash('md5').update(buf).digest('hex');
    isBinary = buf.subarray(0, Math.min(buf.length, 4096)).includes(0);
    if (!isBinary) {
      lineCount = buf.toString('utf8').split(/\r?\n/).length;
    }
  }

  return {
    name: path.basename(abs),
    path: toRelativeWorkspacePath(abs),
    isDirectory,
    size: isDirectory ? 0 : stat.size,
    modifiedAt: stat.mtime.toISOString(),
    createdAt: stat.birthtime.toISOString(),
    extension: isDirectory ? '' : path.extname(abs).toLowerCase(),
    permissions: formatPermissions(stat.mode, isDirectory),
    isHidden: path.basename(abs).startsWith('.'),
    isSymlink,
    mimeCategory: classifyMimeCategory(path.basename(abs), isDirectory),
    sha256,
    md5,
    lineCount,
    encoding: isBinary ? 'Binary' : 'UTF-8',
    isBinary,
  };
}

const PROTECTED_ROOT_DIRS = new Set([
  'projects',
  'apks',
  'archives',
  'working_copies',
  'checkpoints',
  'recycle_bin',
]);

function assertCheckpointTarget(relativePath: string): string {
  if (typeof relativePath !== 'string' || !relativePath.trim()) {
    throw new Error('Checkpoint target must be a project directory inside the workspace.');
  }
  const absPath = resolveSafePath(relativePath);
  const relative = toRelativeWorkspacePath(absPath);
  if (absPath === WORKSPACE_ROOT || PROTECTED_ROOT_DIRS.has(relative)) {
    throw new Error('Checkpoint target cannot be the workspace root or a protected workspace directory.');
  }
  return absPath;
}

async function pathExists(absPath: string): Promise<boolean> {
  try {
    await fs.lstat(absPath);
    return true;
  } catch {
    return false;
  }
}

export async function createEntry(parentRelPath: string, name: string, type: 'file' | 'folder', content = ''): Promise<string> {
  if (!name || name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
    throw new Error('Invalid entry name');
  }
  const targetRel = parentRelPath === '/' || !parentRelPath ? name : `${parentRelPath}/${name}`;
  const abs = resolveSafePath(targetRel);
  if (await pathExists(abs)) {
    throw new Error(`An entry named "${name}" already exists here.`);
  }
  if (type === 'folder') {
    await fs.mkdir(abs, { recursive: true });
  } else {
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, 'utf8');
  }
  return toRelativeWorkspacePath(abs);
}

export async function renameEntry(relativePath: string, newName: string): Promise<string> {
  if (!newName || newName.includes('/') || newName.includes('\\') || newName === '.' || newName === '..') {
    throw new Error('Invalid new name');
  }
  const absOld = resolveSafePath(relativePath, { allowFinalSymlink: true });
  if (absOld === WORKSPACE_ROOT) throw new Error('Cannot rename workspace root');
  const relOld = toRelativeWorkspacePath(absOld);
  if (PROTECTED_ROOT_DIRS.has(relOld)) {
    throw new Error(`Cannot rename protected workspace directory "${relOld}".`);
  }
  const absNew = resolveSafePath(toRelativeWorkspacePath(path.join(path.dirname(absOld), newName)));
  if (absOld === absNew) return toRelativeWorkspacePath(absNew);
  if (await pathExists(absNew)) {
    throw new Error(`Target "${newName}" already exists.`);
  }
  await fs.rename(absOld, absNew);
  return toRelativeWorkspacePath(absNew);
}

export async function copyOrMoveEntry(sourceRel: string, destDirRel: string, mode: 'copy' | 'move'): Promise<string> {
  const absSrc = resolveSafePath(sourceRel);
  if (absSrc === WORKSPACE_ROOT) throw new Error('Cannot copy or move workspace root');
  const relSrc = toRelativeWorkspacePath(absSrc);
  if (mode === 'move' && PROTECTED_ROOT_DIRS.has(relSrc)) {
    throw new Error(`Cannot move protected workspace directory "${relSrc}".`);
  }
  const absDestDir = resolveSafePath(destDirRel);
  const destStat = await fs.stat(absDestDir);
  if (!destStat.isDirectory()) throw new Error('Destination must be a directory');
  const destAbs = path.join(absDestDir, path.basename(absSrc));
  resolveSafePath(toRelativeWorkspacePath(destAbs));

  if (destAbs === absSrc) {
    throw new Error('Source and destination paths are identical');
  }
  if (destAbs.startsWith(absSrc + path.sep)) {
    throw new Error('Cannot copy or move a folder into itself');
  }
  if (await pathExists(destAbs)) {
    throw new Error(`Destination "${toRelativeWorkspacePath(destAbs)}" already exists.`);
  }

  if (mode === 'move') {
    await fs.rename(absSrc, destAbs);
  } else {
    await fs.cp(absSrc, destAbs, { recursive: true });
  }
  return toRelativeWorkspacePath(destAbs);
}

async function readRecycleIndex(): Promise<RecycleBinEntry[]> {
  const indexPath = resolveSafePath('recycle_bin/.index.json');
  try {
    const raw = await fs.readFile(indexPath, 'utf8');
    return JSON.parse(raw) as RecycleBinEntry[];
  } catch {
    return [];
  }
}

async function writeRecycleIndex(entries: RecycleBinEntry[]): Promise<void> {
  const recycleDir = resolveSafePath('recycle_bin');
  const indexPath = resolveSafePath('recycle_bin/.index.json');
  await fs.mkdir(recycleDir, { recursive: true });
  await fs.writeFile(indexPath, JSON.stringify(entries, null, 2), 'utf8');
}

function assertRecycleEntryId(id: string): void {
  if (!/^trash_[0-9]+_[a-f0-9]{6}$/.test(id)) {
    throw new Error('Invalid recycle bin entry id');
  }
}

function assertCheckpointId(id: string): void {
  if (!/^cp_[0-9]+_[a-f0-9]{6}$/.test(id)) {
    throw new Error('Invalid checkpoint id');
  }
}

export async function deleteToRecycleBin(relativePath: string, permanent = false): Promise<{ deleted: boolean; recycleEntry?: RecycleBinEntry }> {
  await ensureWorkspaceInitialized();
  const abs = resolveSafePath(relativePath, { allowFinalSymlink: true });
  if (abs === WORKSPACE_ROOT) throw new Error('Cannot delete workspace root');
  const rel = toRelativeWorkspacePath(abs);
  if (PROTECTED_ROOT_DIRS.has(rel)) {
    throw new Error(`Cannot delete protected workspace directory "${rel}".`);
  }
  const stat = await fs.lstat(abs);
  if (permanent) {
    if (stat.isSymbolicLink()) await fs.unlink(abs);
    else await fs.rm(abs, { recursive: true, force: true });
    return { deleted: true };
  }
  const id = `trash_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const storedPath = resolveSafePath(`recycle_bin/${id}`);
  await fs.rename(abs, storedPath);
  const entry: RecycleBinEntry = {
    id,
    name: path.basename(abs),
    originalPath: toRelativeWorkspacePath(abs),
    deletedAt: new Date().toISOString(),
    size: stat.isDirectory() ? 0 : stat.size,
    isDirectory: stat.isDirectory(),
  };
  const index = await readRecycleIndex();
  index.unshift(entry);
  await writeRecycleIndex(index);
  return { deleted: true, recycleEntry: entry };
}

export async function listRecycleBin(): Promise<RecycleBinEntry[]> {
  await ensureWorkspaceInitialized();
  return readRecycleIndex();
}

export async function restoreFromRecycleBin(id: string): Promise<string> {
  await ensureWorkspaceInitialized();
  assertRecycleEntryId(id);
  const index = await readRecycleIndex();
  const entry = index.find((e) => e.id === id);
  if (!entry) throw new Error('Recycle bin entry not found');
  assertRecycleEntryId(entry.id);
  const storedPath = resolveSafePath(`recycle_bin/${entry.id}`);
  const destAbs = resolveSafePath(entry.originalPath);
  await fs.mkdir(path.dirname(destAbs), { recursive: true });
  await fs.rename(storedPath, destAbs);
  await writeRecycleIndex(index.filter((e) => e.id !== id));
  return entry.originalPath;
}

export async function purgeRecycleBin(id?: string): Promise<void> {
  await ensureWorkspaceInitialized();
  if (id) assertRecycleEntryId(id);
  const index = await readRecycleIndex();
  if (id) {
    const entry = index.find((e) => e.id === id);
    if (entry) {
      assertRecycleEntryId(entry.id);
      await fs.rm(resolveSafePath(`recycle_bin/${entry.id}`), { recursive: true, force: true });
      await writeRecycleIndex(index.filter((e) => e.id !== id));
    }
  } else {
    for (const entry of index) {
      assertRecycleEntryId(entry.id);
      await fs.rm(resolveSafePath(`recycle_bin/${entry.id}`), { recursive: true, force: true });
    }
    await writeRecycleIndex([]);
  }
}

export async function searchWorkspace(
  query: string,
  baseRelPath = '',
  includeContent = false,
): Promise<{ path: string; name: string; isDirectory: boolean; matchLine?: number; snippet?: string }[]> {
  const absBase = resolveSafePath(baseRelPath);
  const results: { path: string; name: string; isDirectory: boolean; matchLine?: number; snippet?: string }[] = [];
  const lowerQ = query.toLowerCase();

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 8 || results.length >= 100) return;
    let items;
    try {
      items = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (results.length >= 100) break;
      if (item.isSymbolicLink() || item.name.startsWith('.') || item.name === 'recycle_bin' || item.name === 'checkpoints' || item.name === 'working_copies' || item.name === 'node_modules') continue;
      const full = path.join(dir, item.name);
      const rel = toRelativeWorkspacePath(full);
      if (item.name.toLowerCase().includes(lowerQ)) {
        results.push({ path: rel, name: item.name, isDirectory: item.isDirectory() });
      }
      if (item.isDirectory()) {
        await walk(full, depth + 1);
      } else if (includeContent && !BINARY_EXTS.has(path.extname(item.name).toLowerCase())) {
        try {
          const stat = await fs.stat(full);
          if (stat.size <= 512 * 1024) {
            const text = await fs.readFile(full, 'utf8');
            const lines = text.split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
              if (lines[i].toLowerCase().includes(lowerQ)) {
                results.push({
                  path: rel,
                  name: item.name,
                  isDirectory: false,
                  matchLine: i + 1,
                  snippet: lines[i].trim().slice(0, 140),
                });
                break;
              }
            }
          }
        } catch {
          // ignore unreadable
        }
      }
    }
  }

  await walk(absBase, 0);
  return results;
}

export async function analyzeStorage(): Promise<StorageBreakdown> {
  await ensureWorkspaceInitialized();
  let totalBytes = 0;
  let fileCount = 0;
  let folderCount = 0;
  const catMap = new Map<string, { bytes: number; count: number }>();
  const allFiles: { path: string; size: number }[] = [];

  async function walk(dir: string): Promise<void> {
    let items;
    try {
      items = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (item.isSymbolicLink()) continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        folderCount += 1;
        await walk(full);
      } else {
        try {
          const stat = await fs.stat(full);
          totalBytes += stat.size;
          fileCount += 1;
          const cat = classifyMimeCategory(item.name, false);
          const cur = catMap.get(cat) ?? { bytes: 0, count: 0 };
          cur.bytes += stat.size;
          cur.count += 1;
          catMap.set(cat, cur);
          allFiles.push({ path: toRelativeWorkspacePath(full), size: stat.size });
        } catch {
          // ignore
        }
      }
    }
  }

  await walk(WORKSPACE_ROOT);
  allFiles.sort((a, b) => b.size - a.size);

  const labelMap: Record<string, string> = {
    code: 'Source Code',
    text: 'Text & Config',
    apk: 'Android APKs',
    archive: 'Archives',
    image: 'Images & Media',
    binary: 'Binaries',
  };

  return {
    totalBytes,
    fileCount,
    folderCount,
    categories: Array.from(catMap.entries())
      .map(([k, v]) => ({ label: labelMap[k] ?? k, bytes: v.bytes, count: v.count }))
      .sort((a, b) => b.bytes - a.bytes),
    largestFiles: allFiles.slice(0, 8),
  };
}

async function readCheckpointsIndex(): Promise<CheckpointRecord[]> {
  const indexPath = resolveSafePath('checkpoints/.index.json');
  try {
    const raw = await fs.readFile(indexPath, 'utf8');
    return JSON.parse(raw) as CheckpointRecord[];
  } catch {
    return [];
  }
}

export async function listCheckpoints(): Promise<CheckpointRecord[]> {
  await ensureWorkspaceInitialized();
  return readCheckpointsIndex();
}

export async function createCheckpoint(projectRelPath: string, label: string, description: string): Promise<CheckpointRecord> {
  await ensureWorkspaceInitialized();
  const absProject = assertCheckpointTarget(projectRelPath);
  const projectStat = await fs.stat(absProject);
  if (!projectStat.isDirectory()) throw new Error('Checkpoint target must be a directory.');
  const id = `cp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const snapDir = resolveSafePath(`checkpoints/${id}`);
  await fs.mkdir(snapDir, { recursive: true });
  await fs.cp(absProject, snapDir, {
    recursive: true,
    filter: (source) => {
      try {
        return !lstatSync(source).isSymbolicLink();
      } catch {
        return false;
      }
    },
  });

  const files: string[] = [];
  let totalBytes = 0;
  async function collect(dir: string): Promise<void> {
    const items = await fs.readdir(dir, { withFileTypes: true });
    for (const item of items) {
      if (item.isSymbolicLink()) continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        await collect(full);
      } else {
        const st = await fs.stat(full);
        totalBytes += st.size;
        files.push(path.relative(snapDir, full).replace(/\\/g, '/'));
      }
    }
  }
  await collect(snapDir);

  const record: CheckpointRecord = {
    id,
    label,
    description,
    createdAt: new Date().toISOString(),
    files,
    projectRoot: toRelativeWorkspacePath(absProject),
    totalBytes,
  };
  const list = await readCheckpointsIndex();
  list.unshift(record);
  await fs.writeFile(
    resolveSafePath('checkpoints/.index.json'),
    JSON.stringify(list.slice(0, 50), null, 2),
    'utf8',
  );
  return record;
}

export async function rollbackCheckpoint(checkpointId: string): Promise<CheckpointRecord> {
  await ensureWorkspaceInitialized();
  assertCheckpointId(checkpointId);
  const list = await readCheckpointsIndex();
  const record = list.find((c) => c.id === checkpointId);
  if (!record) throw new Error('Checkpoint not found');
  assertCheckpointId(record.id);
  const snapDir = resolveSafePath(`checkpoints/${record.id}`);
  const targetAbs = assertCheckpointTarget(record.projectRoot);
  await fs.rm(targetAbs, { recursive: true, force: true });
  await fs.mkdir(targetAbs, { recursive: true });
  await fs.cp(snapDir, targetAbs, {
    recursive: true,
    filter: (source) => {
      try {
        return !lstatSync(source).isSymbolicLink();
      } catch {
        return false;
      }
    },
  });
  return record;
}
