import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import { resolveSafePath, toRelativeWorkspacePath } from './workspaceFs.ts';
import type { ArchiveEntryInfo, ArchiveInspection } from '../../src/types/workstation';

const MAX_ARCHIVE_ENTRIES = 2000;
const MAX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB bomb guard

export const ARCHIVE_FORMAT_SUPPORT = [
  { format: 'ZIP', extensions: ['.zip'], inspect: true, extract: true, create: true, edit: true, note: 'Full ZIP inspect, extract, create, and repackage via fflate.' },
  { format: 'APK / JAR / AAB / APKS / XAPK', extensions: ['.apk', '.jar', '.aab', '.apks', '.xapk'], inspect: true, extract: true, create: true, edit: true, note: 'ZIP-container Android packages supported; AAB bundle-to-APK compilation requires external bundletool.' },
  { format: 'GZIP', extensions: ['.gz'], inspect: true, extract: true, create: true, edit: false, note: 'Single-stream gzip compress and decompress via Node.js zlib.' },
  { format: 'TAR / TAR.GZ', extensions: ['.tar', '.tgz', '.tar.gz'], inspect: true, extract: true, create: false, edit: false, note: 'POSIX USTAR inspection and safe extraction supported.' },
  { format: '7Z / RAR / XZ / ZSTD / WIM', extensions: ['.7z', '.rar', '.xz', '.zst', '.wim'], inspect: false, extract: false, create: false, edit: false, note: 'NOT IMPLEMENTED — requires native C/C++ extractor binaries not present in this Node.js container.' },
];

function isSafeArchiveEntryPath(entryPath: string): boolean {
  if (!entryPath) return false;
  const normalized = entryPath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || normalized.startsWith('..') || normalized.includes('/../') || normalized.endsWith('/..')) {
    return false;
  }
  if (/^[a-zA-Z]:/.test(normalized)) return false;
  return true;
}

function parseTarEntries(buf: Buffer): { name: string; data: Uint8Array; isDirectory: boolean }[] {
  const entries: { name: string; data: Uint8Array; isDirectory: boolean }[] = [];
  let offset = 0;
  while (offset + 512 <= buf.length && entries.length < MAX_ARCHIVE_ENTRIES) {
    const header = buf.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const nameRaw = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const sizeOctal = header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim();
    const typeFlag = header[156];
    const size = parseInt(sizeOctal || '0', 8) || 0;
    offset += 512;
    const isDirectory = typeFlag === 53 || nameRaw.endsWith('/');
    const data = isDirectory ? new Uint8Array(0) : new Uint8Array(buf.subarray(offset, Math.min(offset + size, buf.length)));
    if (nameRaw) {
      entries.push({ name: nameRaw, data, isDirectory });
    }
    offset += Math.ceil(size / 512) * 512;
  }
  return entries;
}

export async function inspectArchive(relativePath: string): Promise<ArchiveInspection> {
  const abs = resolveSafePath(relativePath);
  const st = await fs.stat(abs);
  if (st.size > MAX_UNCOMPRESSED_BYTES) {
    throw new Error(
      `Archive exceeds the ${MAX_UNCOMPRESSED_BYTES / (1024 * 1024)} MB Archive Manager inspection limit. Use APK Workshop for large APK files (up to 2 GB).`,
    );
  }
  const raw = await fs.readFile(abs);
  const lower = relativePath.toLowerCase();
  const entries: ArchiveEntryInfo[] = [];
  let totalUncompressedBytes = 0;
  let pathTraversalBlocked = 0;
  let bombRisk = false;
  const notes: string[] = [];
  let format = 'ZIP';

  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
    format = 'TAR.GZ';
    const decompressed = zlib.gunzipSync(raw, { maxOutputLength: MAX_UNCOMPRESSED_BYTES });
    const parsed = parseTarEntries(decompressed);
    for (const item of parsed) {
      if (!isSafeArchiveEntryPath(item.name)) {
        pathTraversalBlocked += 1;
        continue;
      }
      totalUncompressedBytes += item.data.byteLength;
      entries.push({
        path: item.name,
        name: path.basename(item.name),
        isDirectory: item.isDirectory,
        size: item.data.byteLength,
        compressedSize: Math.round(item.data.byteLength * (raw.length / Math.max(1, decompressed.length))),
        compressionRatio: decompressed.length > 0 ? Math.round((1 - raw.length / decompressed.length) * 100) : 0,
      });
    }
  } else if (lower.endsWith('.tar')) {
    format = 'TAR';
    const parsed = parseTarEntries(raw);
    for (const item of parsed) {
      if (!isSafeArchiveEntryPath(item.name)) {
        pathTraversalBlocked += 1;
        continue;
      }
      totalUncompressedBytes += item.data.byteLength;
      entries.push({
        path: item.name,
        name: path.basename(item.name),
        isDirectory: item.isDirectory,
        size: item.data.byteLength,
        compressedSize: item.data.byteLength,
        compressionRatio: 0,
      });
    }
  } else if (lower.endsWith('.gz')) {
    format = 'GZIP';
    const decompressed = zlib.gunzipSync(raw, { maxOutputLength: MAX_UNCOMPRESSED_BYTES });
    totalUncompressedBytes = decompressed.length;
    const innerName = path.basename(relativePath).replace(/\.gz$/i, '') || 'payload.bin';
    entries.push({
      path: innerName,
      name: innerName,
      isDirectory: false,
      size: decompressed.length,
      compressedSize: raw.length,
      compressionRatio: decompressed.length > 0 ? Math.round((1 - raw.length / decompressed.length) * 100) : 0,
    });
  } else if (lower.endsWith('.zip') || lower.endsWith('.apk') || lower.endsWith('.jar') || lower.endsWith('.aab') || lower.endsWith('.apks') || lower.endsWith('.xapk')) {
    format = path.extname(lower).slice(1).toUpperCase();
    const unzipped = unzipSync(new Uint8Array(raw));
    const keys = Object.keys(unzipped);
    if (keys.length > MAX_ARCHIVE_ENTRIES) {
      bombRisk = true;
      notes.push(`Archive exceeds entry cap (${MAX_ARCHIVE_ENTRIES}); truncated listing.`);
    }
    const validItems: { key: string; data: Uint8Array; isDirectory: boolean }[] = [];
    for (const key of keys.slice(0, MAX_ARCHIVE_ENTRIES)) {
      if (!isSafeArchiveEntryPath(key)) {
        pathTraversalBlocked += 1;
        continue;
      }
      const data = unzipped[key];
      const isDirectory = key.endsWith('/');
      totalUncompressedBytes += data.byteLength;
      if (totalUncompressedBytes > MAX_UNCOMPRESSED_BYTES) {
        bombRisk = true;
        notes.push(`Uncompressed payload exceeds ${MAX_UNCOMPRESSED_BYTES / (1024 * 1024)}MB safety threshold.`);
        break;
      }
      validItems.push({ key, data, isDirectory });
    }
    const overallRatio = totalUncompressedBytes > 0 ? Math.max(0, Math.round((1 - raw.length / totalUncompressedBytes) * 100)) : 0;
    const scaleFactor = totalUncompressedBytes > 0 ? raw.length / totalUncompressedBytes : 1;
    for (const { key, data, isDirectory } of validItems) {
      entries.push({
        path: key,
        name: path.basename(key.replace(/\/$/, '')) || key,
        isDirectory,
        size: data.byteLength,
        compressedSize: isDirectory ? 0 : Math.min(data.byteLength, Math.round(data.byteLength * scaleFactor)),
        compressionRatio: isDirectory ? 0 : overallRatio,
      });
    }
  } else {
    throw new Error(`Archive format "${path.extname(lower)}" is not supported for inspection in this runtime.`);
  }

  if (pathTraversalBlocked > 0) {
    notes.push(`Blocked ${pathTraversalBlocked} unsafe entry path(s) attempting directory traversal.`);
  }
  if (notes.length === 0) {
    notes.push('Integrity check passed with zero path-traversal or decompression-bomb flags.');
  }

  return {
    archivePath: toRelativeWorkspacePath(abs),
    format,
    entryCount: entries.length,
    totalUncompressedBytes,
    totalCompressedBytes: raw.length,
    integrityValid: !bombRisk && pathTraversalBlocked === 0,
    securityChecks: {
      pathTraversalBlocked,
      bombRisk,
      notes,
    },
    entries,
  };
}

export async function extractArchive(archiveRelPath: string, destDirRelPath: string): Promise<{ destination: string; extractedFiles: number; skippedUnsafe: number }> {
  const absArchive = resolveSafePath(archiveRelPath);
  const st = await fs.stat(absArchive);
  if (st.size > MAX_UNCOMPRESSED_BYTES) {
    throw new Error(
      `Archive exceeds the ${MAX_UNCOMPRESSED_BYTES / (1024 * 1024)} MB safe extraction limit.`,
    );
  }
  const absDest = resolveSafePath(destDirRelPath);
  await fs.mkdir(absDest, { recursive: true });

  const raw = await fs.readFile(absArchive);
  const lower = archiveRelPath.toLowerCase();
  let extractedFiles = 0;
  let skippedUnsafe = 0;
  let runningBytes = 0;

  const writeSafeEntry = async (entryPath: string, data: Uint8Array, isDirectory: boolean) => {
    if (!isSafeArchiveEntryPath(entryPath)) {
      skippedUnsafe += 1;
      return;
    }
    runningBytes += data.byteLength;
    if (runningBytes > MAX_UNCOMPRESSED_BYTES || extractedFiles >= MAX_ARCHIVE_ENTRIES) {
      throw new Error('Archive extraction aborted: safety size or entry limit exceeded.');
    }
    const targetAbs = path.resolve(absDest, entryPath);
    if (targetAbs !== absDest && !targetAbs.startsWith(absDest + path.sep)) {
      skippedUnsafe += 1;
      return;
    }
    if (isDirectory) {
      await fs.mkdir(targetAbs, { recursive: true });
    } else {
      await fs.mkdir(path.dirname(targetAbs), { recursive: true });
      await fs.writeFile(targetAbs, data);
      extractedFiles += 1;
    }
  };

  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
    const decompressed = zlib.gunzipSync(raw, { maxOutputLength: MAX_UNCOMPRESSED_BYTES });
    for (const item of parseTarEntries(decompressed)) {
      await writeSafeEntry(item.name, item.data, item.isDirectory);
    }
  } else if (lower.endsWith('.tar')) {
    for (const item of parseTarEntries(raw)) {
      await writeSafeEntry(item.name, item.data, item.isDirectory);
    }
  } else if (lower.endsWith('.gz')) {
    const decompressed = zlib.gunzipSync(raw, { maxOutputLength: MAX_UNCOMPRESSED_BYTES });
    const innerName = path.basename(archiveRelPath).replace(/\.gz$/i, '') || 'extracted.bin';
    await writeSafeEntry(innerName, new Uint8Array(decompressed), false);
  } else if (
    lower.endsWith('.zip') ||
    lower.endsWith('.apk') ||
    lower.endsWith('.jar') ||
    lower.endsWith('.aab') ||
    lower.endsWith('.apks') ||
    lower.endsWith('.xapk')
  ) {
    const unzipped = unzipSync(new Uint8Array(raw));
    for (const [entryPath, data] of Object.entries(unzipped)) {
      await writeSafeEntry(entryPath, data, entryPath.endsWith('/'));
    }
  } else {
    throw new Error(`Archive format "${path.extname(lower) || 'unknown'}" is not supported for extraction in this runtime.`);
  }

  return {
    destination: toRelativeWorkspacePath(absDest),
    extractedFiles,
    skippedUnsafe,
  };
}

export async function createZipArchive(sourceRelPaths: string[], outputArchiveRelPath: string, compressionLevel: 0 | 1 | 6 | 9 = 6): Promise<{ archivePath: string; fileCount: number; size: number }> {
  const absOut = resolveSafePath(outputArchiveRelPath);
  const zipPayload: Zippable = {};
  let fileCount = 0;

  async function addPath(absPath: string, zipPrefix: string): Promise<void> {
    const st = await fs.stat(absPath);
    if (st.isDirectory()) {
      const items = await fs.readdir(absPath, { withFileTypes: true });
      for (const item of items) {
        await addPath(path.join(absPath, item.name), zipPrefix ? `${zipPrefix}/${item.name}` : item.name);
      }
    } else {
      if (fileCount >= MAX_ARCHIVE_ENTRIES) throw new Error('Too many files for archive creation');
      const data = await fs.readFile(absPath);
      zipPayload[zipPrefix] = [new Uint8Array(data), { level: compressionLevel }];
      fileCount += 1;
    }
  }

  for (const rel of sourceRelPaths) {
    const absSrc = resolveSafePath(rel);
    const base = path.basename(absSrc);
    await addPath(absSrc, base);
  }

  const zipped = zipSync(zipPayload);
  await fs.mkdir(path.dirname(absOut), { recursive: true });
  await fs.writeFile(absOut, zipped);

  return {
    archivePath: toRelativeWorkspacePath(absOut),
    fileCount,
    size: zipped.byteLength,
  };
}
