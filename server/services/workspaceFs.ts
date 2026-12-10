import fs from 'node:fs/promises';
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
const RECYCLE_INDEX_FILE = path.join(RECYCLE_BIN_DIR, '.index.json');
const CHECKPOINTS_INDEX_FILE = path.join(CHECKPOINTS_DIR, '.index.json');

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
export function resolveSafePath(relativePath: string): string {
  const cleaned = (relativePath || '').replace(/^\/+/, '').replace(/\\/g, '/');
  const resolved = path.resolve(WORKSPACE_ROOT, cleaned);
  if (resolved !== WORKSPACE_ROOT && !resolved.startsWith(WORKSPACE_ROOT + path.sep)) {
    throw new Error(`Path traversal blocked: "${relativePath}" escapes workspace root.`);
  }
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
  await Promise.all([
    fs.mkdir(WORKSPACE_ROOT, { recursive: true }),
    fs.mkdir(PROJECTS_DIR, { recursive: true }),
    fs.mkdir(APKS_DIR, { recursive: true }),
    fs.mkdir(path.join(WORKSPACE_ROOT, 'archives'), { recursive: true }),
    fs.mkdir(WORKING_COPIES_DIR, { recursive: true }),
    fs.mkdir(CHECKPOINTS_DIR, { recursive: true }),
    fs.mkdir(RECYCLE_BIN_DIR, { recursive: true }),
  ]);

  const webProjectDir = path.join(PROJECTS_DIR, 'pulse-web-app');
  try {
    await fs.access(webProjectDir);
  } catch {
    await fs.mkdir(webProjectDir, { recursive: true });
    await fs.writeFile(
      path.join(webProjectDir, 'index.html'),
      `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Pulse Telemetry Preview</title>
    <link rel="stylesheet" href="./styles.css" />
  </head>
  <body>
    <main class="shell">
      <header class="top">
        <span class="kicker">Live Preview Sandbox</span>
        <h1>Pulse Metric Inspector</h1>
        <p class="sub">Edit HTML, CSS, or JavaScript in Code Studio and reload preview to verify changes.</p>
      </header>
      <section class="grid">
        <article class="metric">
          <span class="label">Build Pipeline</span>
          <strong id="status-val">Ready</strong>
        </article>
        <article class="metric">
          <span class="label">Active Tasks</span>
          <strong id="counter-val">3</strong>
        </article>
      </section>
      <div class="actions">
        <button id="btn-increment" type="button">Add Task</button>
        <button id="btn-reset" type="button" class="secondary">Reset</button>
      </div>
    </main>
    <script src="./app.js"></script>
  </body>
</html>
`,
      'utf8',
    );
    await fs.writeFile(
      path.join(webProjectDir, 'styles.css'),
      `:root {
  color-scheme: dark;
  font-family: 'Plus Jakarta Sans', system-ui, sans-serif;
}
body {
  margin: 0;
  min-height: 100vh;
  background: #070d19;
  color: #e6edf7;
  display: grid;
  place-items: center;
  padding: 24px;
}
.shell {
  width: 100%;
  max-width: 560px;
  background: #0e172a;
  border: 1px solid rgba(148, 163, 184, 0.16);
  border-radius: 12px;
  padding: 24px;
}
.kicker {
  font-size: 12px;
  color: #22d3ee;
  font-weight: 600;
}
h1 {
  margin: 6px 0 8px;
  font-size: 22px;
}
.sub {
  margin: 0 0 20px;
  color: #94a3b8;
  font-size: 14px;
  line-height: 1.5;
}
.grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-bottom: 20px;
}
.metric {
  background: #152238;
  border: 1px solid rgba(148, 163, 184, 0.14);
  border-radius: 8px;
  padding: 14px;
}
.label {
  display: block;
  font-size: 12px;
  color: #94a3b8;
  margin-bottom: 4px;
}
strong {
  font-size: 20px;
  font-family: 'JetBrains Mono', monospace;
}
.actions {
  display: flex;
  gap: 10px;
}
button {
  background: #06b6d4;
  color: #04101a;
  border: none;
  border-radius: 8px;
  padding: 10px 16px;
  font-weight: 600;
  cursor: pointer;
}
button.secondary {
  background: transparent;
  color: #cbd5e1;
  border: 1px solid rgba(148, 163, 184, 0.24);
}
`,
      'utf8',
    );
    await fs.writeFile(
      path.join(webProjectDir, 'app.js'),
      `let tasks = 3;
const counterEl = document.getElementById('counter-val');
const statusEl = document.getElementById('status-val');

document.getElementById('btn-increment')?.addEventListener('click', () => {
  tasks += 1;
  if (counterEl) counterEl.textContent = String(tasks);
  if (statusEl) statusEl.textContent = tasks > 5 ? 'High Load' : 'Nominal';
});

document.getElementById('btn-reset')?.addEventListener('click', () => {
  tasks = 3;
  if (counterEl) counterEl.textContent = String(tasks);
  if (statusEl) statusEl.textContent = 'Ready';
});
`,
      'utf8',
    );
  }

  const scriptProjectDir = path.join(PROJECTS_DIR, 'script-lab');
  try {
    await fs.access(scriptProjectDir);
  } catch {
    await fs.mkdir(scriptProjectDir, { recursive: true });
    await fs.writeFile(
      path.join(scriptProjectDir, 'benchmark.js'),
      `// Runnable Node.js script for Build Center & Execution Console
function computePrimes(limit) {
  const primes = [];
  for (let n = 2; n <= limit; n++) {
    let isPrime = true;
    for (let d = 2; d * d <= n; d++) {
      if (n % d === 0) {
        isPrime = false;
        break;
      }
    }
    if (isPrime) primes.push(n);
  }
  return primes;
}

const primes = computePrimes(100);
console.log('AI Manager Node.js Sandbox Check');
console.log('Primes up to 100:', primes.length, 'values');
console.log('First 10:', primes.slice(0, 10).join(', '));
`,
      'utf8',
    );
    await fs.writeFile(
      path.join(scriptProjectDir, 'analyze.py'),
      `# Runnable Python 3 script for AI Manager Execution Engine
import math
import platform

values = [12.4, 15.8, 14.1, 19.3, 16.5, 13.9]
mean = sum(values) / len(values)
variance = sum((x - mean) ** 2 for x in values) / len(values)
stddev = math.sqrt(variance)

print(f"Python Runtime: {platform.python_version()}")
print(f"Samples: {len(values)} | Mean: {mean:.2f} | StdDev: {stddev:.2f}")
`,
      'utf8',
    );
    await fs.writeFile(
      path.join(scriptProjectDir, 'MainActivity.kt'),
      `package com.aimanager.demo

import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import android.widget.Button
import android.widget.TextView

class MainActivity : AppCompatActivity() {
    private var clickCount = 0

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        val statusText = findViewById<TextView>(R.id.tv_status)
        val syncButton = findViewById<Button>(R.id.btn_sync_workspace)

        syncButton.setOnClickListener {
            clickCount++
            statusText.text = "Synced $clickCount times"
        }
    }
}
`,
      'utf8',
    );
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
  const abs = resolveSafePath(relativePath);
  const stat = await fs.lstat(abs);
  const isDirectory = stat.isDirectory();
  let sha256 = 'N/A (directory)';
  let md5 = 'N/A (directory)';
  let lineCount: number | undefined;
  let isBinary = false;

  if (!isDirectory && stat.size <= 50 * 1024 * 1024) {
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
    isSymlink: stat.isSymbolicLink(),
    mimeCategory: classifyMimeCategory(path.basename(abs), isDirectory),
    sha256,
    md5,
    lineCount,
    encoding: isBinary ? 'Binary' : 'UTF-8',
    isBinary,
  };
}

export async function createEntry(parentRelPath: string, name: string, type: 'file' | 'folder', content = ''): Promise<string> {
  if (!name || name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
    throw new Error('Invalid entry name');
  }
  const targetRel = parentRelPath === '/' || !parentRelPath ? name : `${parentRelPath}/${name}`;
  const abs = resolveSafePath(targetRel);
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
  const absOld = resolveSafePath(relativePath);
  if (absOld === WORKSPACE_ROOT) throw new Error('Cannot rename workspace root');
  const absNew = resolveSafePath(toRelativeWorkspacePath(path.join(path.dirname(absOld), newName)));
  if (absOld === absNew) return toRelativeWorkspacePath(absNew);
  await fs.rename(absOld, absNew);
  return toRelativeWorkspacePath(absNew);
}

export async function copyOrMoveEntry(sourceRel: string, destDirRel: string, mode: 'copy' | 'move'): Promise<string> {
  const absSrc = resolveSafePath(sourceRel);
  if (absSrc === WORKSPACE_ROOT) throw new Error('Cannot copy or move workspace root');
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

  if (mode === 'move') {
    await fs.rename(absSrc, destAbs);
  } else {
    await fs.cp(absSrc, destAbs, { recursive: true });
  }
  return toRelativeWorkspacePath(destAbs);
}

async function readRecycleIndex(): Promise<RecycleBinEntry[]> {
  try {
    const raw = await fs.readFile(RECYCLE_INDEX_FILE, 'utf8');
    return JSON.parse(raw) as RecycleBinEntry[];
  } catch {
    return [];
  }
}

async function writeRecycleIndex(entries: RecycleBinEntry[]): Promise<void> {
  await fs.mkdir(RECYCLE_BIN_DIR, { recursive: true });
  await fs.writeFile(RECYCLE_INDEX_FILE, JSON.stringify(entries, null, 2), 'utf8');
}

export async function deleteToRecycleBin(relativePath: string, permanent = false): Promise<{ deleted: boolean; recycleEntry?: RecycleBinEntry }> {
  const abs = resolveSafePath(relativePath);
  if (abs === WORKSPACE_ROOT) throw new Error('Cannot delete workspace root');
  const stat = await fs.stat(abs);
  if (permanent) {
    await fs.rm(abs, { recursive: true, force: true });
    return { deleted: true };
  }
  const id = `trash_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const storedPath = path.join(RECYCLE_BIN_DIR, id);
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
  const index = await readRecycleIndex();
  const entry = index.find((e) => e.id === id);
  if (!entry) throw new Error('Recycle bin entry not found');
  const storedPath = path.join(RECYCLE_BIN_DIR, entry.id);
  const destAbs = resolveSafePath(entry.originalPath);
  await fs.mkdir(path.dirname(destAbs), { recursive: true });
  await fs.rename(storedPath, destAbs);
  await writeRecycleIndex(index.filter((e) => e.id !== id));
  return entry.originalPath;
}

export async function purgeRecycleBin(id?: string): Promise<void> {
  const index = await readRecycleIndex();
  if (id) {
    const entry = index.find((e) => e.id === id);
    if (entry) {
      await fs.rm(path.join(RECYCLE_BIN_DIR, entry.id), { recursive: true, force: true });
      await writeRecycleIndex(index.filter((e) => e.id !== id));
    }
  } else {
    for (const entry of index) {
      await fs.rm(path.join(RECYCLE_BIN_DIR, entry.id), { recursive: true, force: true });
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
      if (item.name.startsWith('.') || item.name === 'recycle_bin' || item.name === 'checkpoints' || item.name === 'working_copies' || item.name === 'node_modules') continue;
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
  try {
    const raw = await fs.readFile(CHECKPOINTS_INDEX_FILE, 'utf8');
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
  const absProject = resolveSafePath(projectRelPath);
  const id = `cp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const snapDir = path.join(CHECKPOINTS_DIR, id);
  await fs.mkdir(snapDir, { recursive: true });
  await fs.cp(absProject, snapDir, { recursive: true });

  const files: string[] = [];
  let totalBytes = 0;
  async function collect(dir: string): Promise<void> {
    const items = await fs.readdir(dir, { withFileTypes: true });
    for (const item of items) {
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
  await fs.writeFile(CHECKPOINTS_INDEX_FILE, JSON.stringify(list.slice(0, 50), null, 2), 'utf8');
  return record;
}

export async function rollbackCheckpoint(checkpointId: string): Promise<CheckpointRecord> {
  const list = await readCheckpointsIndex();
  const record = list.find((c) => c.id === checkpointId);
  if (!record) throw new Error('Checkpoint not found');
  const snapDir = path.join(CHECKPOINTS_DIR, record.id);
  const targetAbs = resolveSafePath(record.projectRoot);
  await fs.rm(targetAbs, { recursive: true, force: true });
  await fs.mkdir(targetAbs, { recursive: true });
  await fs.cp(snapDir, targetAbs, { recursive: true });
  return record;
}
