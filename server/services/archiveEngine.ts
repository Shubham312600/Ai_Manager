import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { Unzip, UnzipInflate, zipSync, type Zippable } from 'fflate';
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
  if (!entryPath || entryPath.includes('\0')) return false;
  const normalized = entryPath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return false;

  const pathWithoutTrailingSlash = normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
  if (!pathWithoutTrailingSlash) return false;
  return pathWithoutTrailingSlash.split('/').every(
    (segment) => segment.length > 0 && segment !== '.' && segment !== '..' && !/^[a-zA-Z]:/.test(segment),
  );
}

interface StreamedZipEntry {
  key: string;
  size: number;
  data: Uint8Array | null;
  compressedSize: number;
  isDirectory: boolean;
}

interface StreamedZipResult {
  entries: StreamedZipEntry[];
  totalUncompressedBytes: number;
  skippedUnsafe: number;
  entryLimitExceeded: boolean;
}

function streamZipEntries(raw: Uint8Array, collectData: boolean): StreamedZipResult {
  const entries: StreamedZipEntry[] = [];
  let totalUncompressedBytes = 0;
  let skippedUnsafe = 0;
  let entryCount = 0;
  let entryLimitExceeded = false;
  let failure: Error | null = null;

  const unzipper = new Unzip((file) => {
    if (failure) return;
    entryCount += 1;
    if (entryCount > MAX_ARCHIVE_ENTRIES) {
      entryLimitExceeded = true;
      return;
    }
    if (!isSafeArchiveEntryPath(file.name)) {
      skippedUnsafe += 1;
      return;
    }
    const declaredSize = file.originalSize ?? 0;
    if (declaredSize > MAX_UNCOMPRESSED_BYTES - totalUncompressedBytes) {
      failure = new Error(
        `ZIP uncompressed payload exceeds the ${MAX_UNCOMPRESSED_BYTES / (1024 * 1024)} MB safety limit.`,
      );
      return;
    }

    const chunks: Uint8Array[] = [];
    let entryBytes = 0;
    file.ondata = (error, chunk, final) => {
      if (failure) return;
      if (error) {
        failure = new Error(`Unable to decompress ZIP entry "${file.name}".`);
        return;
      }

      entryBytes += chunk.byteLength;
      totalUncompressedBytes += chunk.byteLength;
      if (totalUncompressedBytes > MAX_UNCOMPRESSED_BYTES) {
        failure = new Error(
          `ZIP uncompressed payload exceeds the ${MAX_UNCOMPRESSED_BYTES / (1024 * 1024)} MB safety limit.`,
        );
        file.terminate?.();
        return;
      }

      if (collectData && chunk.byteLength > 0) chunks.push(chunk);
      if (!final) return;

      let data: Uint8Array | null = null;
      if (collectData) {
        data = new Uint8Array(entryBytes);
        let offset = 0;
        for (const part of chunks) {
          data.set(part, offset);
          offset += part.byteLength;
        }
        chunks.length = 0;
      }

      entries.push({
        key: file.name,
        size: entryBytes,
        data,
        compressedSize: file.size ?? 0,
        isDirectory: file.name.endsWith('/'),
      });
    };

    try {
      file.start();
    } catch (error) {
      failure = error instanceof Error ? error : new Error('Unable to start ZIP entry decompression.');
    }
  });
  unzipper.register(UnzipInflate);

  try {
    if (raw.byteLength === 0) {
      unzipper.push(new Uint8Array(0), true);
    } else {
      const inputChunkSize = 64 * 1024;
      for (let offset = 0; offset < raw.byteLength; offset += inputChunkSize) {
        const end = Math.min(offset + inputChunkSize, raw.byteLength);
        unzipper.push(raw.subarray(offset, end), end === raw.byteLength);
        if (failure) break;
      }
    }
  } catch (error) {
    if (!failure) failure = error instanceof Error ? error : new Error('Invalid ZIP archive.');
  }

  if (failure) throw failure;
  return { entries, totalUncompressedBytes, skippedUnsafe, entryLimitExceeded };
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
    const streamed = streamZipEntries(new Uint8Array(raw), false);
    totalUncompressedBytes = streamed.totalUncompressedBytes;
    pathTraversalBlocked += streamed.skippedUnsafe;
    if (streamed.entryLimitExceeded) {
      bombRisk = true;
      notes.push(`Archive exceeds entry cap (${MAX_ARCHIVE_ENTRIES}); remaining entries were not decompressed.`);
    }
    for (const { key, size, compressedSize, isDirectory } of streamed.entries) {
      entries.push({
        path: key,
        name: path.basename(key.replace(/\/$/, '')) || key,
        isDirectory,
        size,
        compressedSize: isDirectory ? 0 : compressedSize,
        compressionRatio: isDirectory || size === 0 ? 0 : Math.max(0, Math.round((1 - compressedSize / size) * 100)),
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
    const safeTargetAbs = resolveSafePath(toRelativeWorkspacePath(targetAbs));
    if (isDirectory) {
      await fs.mkdir(safeTargetAbs, { recursive: true });
    } else {
      await fs.mkdir(path.dirname(safeTargetAbs), { recursive: true });
      await fs.writeFile(safeTargetAbs, data);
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
    const streamed = streamZipEntries(new Uint8Array(raw), true);
    if (streamed.entryLimitExceeded) {
      throw new Error(`Archive exceeds entry cap (${MAX_ARCHIVE_ENTRIES}).`);
    }
    skippedUnsafe += streamed.skippedUnsafe;
    for (const entry of streamed.entries) {
      await writeSafeEntry(entry.key, entry.data ?? new Uint8Array(0), entry.isDirectory);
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
  let entryCount = 0;
  let totalSourceBytes = 0;

  async function addPath(absPath: string, zipPrefix: string, isRoot = false): Promise<void> {
    if (path.resolve(absPath) === absOut) return;
    const st = await fs.lstat(absPath);
    if (st.isSymbolicLink()) {
      throw new Error(`Archive creation does not follow symbolic link "${toRelativeWorkspacePath(absPath)}".`);
    }
    if (st.isDirectory()) {
      if (!isRoot && ++entryCount > MAX_ARCHIVE_ENTRIES) {
        throw new Error(`Archive creation exceeds the ${MAX_ARCHIVE_ENTRIES} entry limit.`);
      }
      const items = await fs.readdir(absPath, { withFileTypes: true });
      for (const item of items) {
        await addPath(path.join(absPath, item.name), zipPrefix ? `${zipPrefix}/${item.name}` : item.name);
      }
      return;
    }
    if (!st.isFile()) {
      throw new Error(`Archive creation does not support non-regular file "${toRelativeWorkspacePath(absPath)}".`);
    }
    if (++entryCount > MAX_ARCHIVE_ENTRIES) {
      throw new Error(`Archive creation exceeds the ${MAX_ARCHIVE_ENTRIES} entry limit.`);
    }
    if (st.size > MAX_UNCOMPRESSED_BYTES - totalSourceBytes) {
      throw new Error(`Archive source payload exceeds the ${MAX_UNCOMPRESSED_BYTES / (1024 * 1024)} MB safety limit.`);
    }
    const data = await fs.readFile(absPath);
    if (data.byteLength > MAX_UNCOMPRESSED_BYTES - totalSourceBytes) {
      throw new Error(`Archive source payload exceeds the ${MAX_UNCOMPRESSED_BYTES / (1024 * 1024)} MB safety limit.`);
    }
    totalSourceBytes += data.byteLength;
    zipPayload[zipPrefix] = [new Uint8Array(data), { level: compressionLevel }];
    fileCount += 1;
  }

  for (const rel of sourceRelPaths) {
    const absSrc = resolveSafePath(rel);
    await addPath(absSrc, path.basename(absSrc), true);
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
