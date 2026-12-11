import { inflateSync } from 'fflate';

export const MAX_APK_SIZE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB

export interface RandomAccessSource {
  size: number;
  readRange(offset: number, length: number): Promise<Uint8Array>;
}

export interface StreamingZipEntry {
  name: string;
  compressionMethod: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  isDirectory: boolean;
}

const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const CD_ENTRY_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

function readUint64LE(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 4294967296 + lo;
}

/**
 * Wraps a browser File/Blob as a zero-copy random-access byte source using Blob.slice().
 */
export function blobToRandomAccessSource(blob: Blob): RandomAccessSource {
  return {
    size: blob.size,
    async readRange(offset: number, length: number): Promise<Uint8Array> {
      const start = Math.max(0, Math.min(offset, blob.size));
      const end = Math.max(start, Math.min(start + length, blob.size));
      const ab = await blob.slice(start, end).arrayBuffer();
      return new Uint8Array(ab);
    },
  };
}

/**
 * Wraps an in-memory Uint8Array as a RandomAccessSource (useful for unit tests and small buffers).
 */
export function bufferToRandomAccessSource(bytes: Uint8Array): RandomAccessSource {
  return {
    size: bytes.byteLength,
    async readRange(offset: number, length: number): Promise<Uint8Array> {
      const start = Math.max(0, Math.min(offset, bytes.byteLength));
      const end = Math.max(start, Math.min(start + length, bytes.byteLength));
      return bytes.subarray(start, end);
    },
  };
}

/**
 * Reads ONLY the ZIP/APK Central Directory from the end of a file (supporting ZIP64 and files up to 2 GB+)
 * without loading the archive payload into memory.
 */
export async function readZipCentralDirectory(source: RandomAccessSource): Promise<StreamingZipEntry[]> {
  if (source.size < 22) {
    throw new Error('File is too small to be a valid ZIP/APK archive.');
  }

  const maxTail = Math.min(source.size, 65557);
  const tailOffset = source.size - maxTail;
  const tail = await source.readRange(tailOffset, maxTail);
  const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);

  // Locate End of Central Directory (EOCD) scanning backwards
  let eocdPos = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tailView.getUint32(i, true) === EOCD_SIG) {
      const commentLen = tailView.getUint16(i + 20, true);
      if (i + 22 + commentLen <= tail.byteLength) {
        eocdPos = i;
        break;
      }
    }
  }

  if (eocdPos < 0) {
    throw new Error('ZIP End of Central Directory signature not found — file is not a valid APK or ZIP archive.');
  }

  let cdEntryCount = tailView.getUint16(eocdPos + 10, true);
  let cdSize = tailView.getUint32(eocdPos + 12, true);
  let cdOffset = tailView.getUint32(eocdPos + 16, true);

  // Check for ZIP64 EOCD Locator immediately preceding EOCD (20 bytes before EOCD)
  const eocdAbsPos = tailOffset + eocdPos;
  if (
    (cdEntryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) &&
    eocdAbsPos >= 20
  ) {
    const locBuf =
      eocdPos >= 20
        ? tail.subarray(eocdPos - 20, eocdPos)
        : await source.readRange(eocdAbsPos - 20, 20);
    const locView = new DataView(locBuf.buffer, locBuf.byteOffset, locBuf.byteLength);
    if (locView.getUint32(0, true) === ZIP64_LOCATOR_SIG) {
      const zip64EocdOffset = readUint64LE(locView, 8);
      if (zip64EocdOffset + 56 <= source.size) {
        const z64 = await source.readRange(zip64EocdOffset, 56);
        const z64View = new DataView(z64.buffer, z64.byteOffset, z64.byteLength);
        if (z64View.getUint32(0, true) === ZIP64_EOCD_SIG) {
          cdEntryCount = readUint64LE(z64View, 32);
          cdSize = readUint64LE(z64View, 40);
          cdOffset = readUint64LE(z64View, 48);
        }
      }
    }
  }

  if (cdSize > 64 * 1024 * 1024) {
    throw new Error('ZIP Central Directory exceeds 64 MB safety cap.');
  }
  if (cdOffset + cdSize > source.size) {
    throw new Error('ZIP Central Directory extends past end of file — archive may be truncated.');
  }

  const cdBytes = await source.readRange(cdOffset, cdSize);
  const cdView = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);
  const entries: StreamingZipEntry[] = [];
  let pos = 0;

  while (pos + 46 <= cdBytes.byteLength) {
    if (cdView.getUint32(pos, true) !== CD_ENTRY_SIG) {
      break;
    }
    const compressionMethod = cdView.getUint16(pos + 10, true);
    const crc32 = cdView.getUint32(pos + 16, true);
    let compressedSize = cdView.getUint32(pos + 20, true);
    let uncompressedSize = cdView.getUint32(pos + 24, true);
    const nameLen = cdView.getUint16(pos + 28, true);
    const extraLen = cdView.getUint16(pos + 30, true);
    const commentLen = cdView.getUint16(pos + 32, true);
    let localHeaderOffset = cdView.getUint32(pos + 42, true);

    const nameStart = pos + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > cdBytes.byteLength) break;
    const name = utf8Decoder.decode(cdBytes.subarray(nameStart, nameEnd));

    // Parse ZIP64 Extended Information Extra Field (header ID 0x0001) if needed
    if (
      (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) &&
      extraLen >= 4
    ) {
      let exPos = nameEnd;
      const exEnd = Math.min(cdBytes.byteLength, nameEnd + extraLen);
      while (exPos + 4 <= exEnd) {
        const headerId = cdView.getUint16(exPos, true);
        const dataSize = cdView.getUint16(exPos + 2, true);
        exPos += 4;
        if (headerId === 0x0001) {
          let cursor = exPos;
          if (uncompressedSize === 0xffffffff && cursor + 8 <= exEnd) {
            uncompressedSize = readUint64LE(cdView, cursor);
            cursor += 8;
          }
          if (compressedSize === 0xffffffff && cursor + 8 <= exEnd) {
            compressedSize = readUint64LE(cdView, cursor);
            cursor += 8;
          }
          if (localHeaderOffset === 0xffffffff && cursor + 8 <= exEnd) {
            localHeaderOffset = readUint64LE(cdView, cursor);
            cursor += 8;
          }
          break;
        }
        exPos += dataSize;
      }
    }

    entries.push({
      name,
      compressionMethod,
      crc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      isDirectory: name.endsWith('/'),
    });

    pos = nameEnd + extraLen + commentLen;
    if (entries.length >= 200_000) break;
  }

  return entries;
}

/**
 * Extracts a single entry from a RandomAccessSource without loading the rest of the archive into RAM.
 */
export async function extractZipEntry(
  source: RandomAccessSource,
  entry: StreamingZipEntry,
  maxEntryBytes = 64 * 1024 * 1024,
): Promise<Uint8Array> {
  if (entry.isDirectory) return new Uint8Array(0);
  if (entry.uncompressedSize > maxEntryBytes) {
    throw new Error(
      `Entry "${entry.name}" (${Math.round(entry.uncompressedSize / (1024 * 1024))} MB) exceeds single-entry memory cap.`,
    );
  }
  if (entry.localHeaderOffset + 30 > source.size) {
    throw new Error(`Invalid local header offset for "${entry.name}".`);
  }

  const lfh = await source.readRange(entry.localHeaderOffset, 30);
  const lfhView = new DataView(lfh.buffer, lfh.byteOffset, lfh.byteLength);
  if (lfhView.getUint32(0, true) !== LFH_SIG) {
    throw new Error(`Corrupt ZIP local file header for "${entry.name}".`);
  }

  const nameLen = lfhView.getUint16(26, true);
  const extraLen = lfhView.getUint16(28, true);
  const dataOffset = entry.localHeaderOffset + 30 + nameLen + extraLen;

  if (dataOffset + entry.compressedSize > source.size) {
    throw new Error(`Compressed data for "${entry.name}" extends past archive end.`);
  }

  const compressed = await source.readRange(dataOffset, entry.compressedSize);
  if (entry.compressionMethod === 0) {
    return compressed;
  }
  if (entry.compressionMethod === 8) {
    return inflateSync(compressed);
  }
  throw new Error(`Unsupported ZIP compression method ${entry.compressionMethod} for "${entry.name}".`);
}

/**
 * Computes a fast deterministic fingerprint over head, middle, and tail slices + file size
 * so 2 GB APKs get an instant stable ID without reading 2 GB through JS crypto.
 */
export async function computeFastArchiveFingerprint(source: RandomAccessSource): Promise<string> {
  const sampleSize = 65536;
  const chunks: Uint8Array[] = [];
  chunks.push(await source.readRange(0, Math.min(sampleSize, source.size)));
  if (source.size > sampleSize * 2) {
    const mid = Math.floor(source.size / 2);
    chunks.push(await source.readRange(mid, Math.min(sampleSize, source.size - mid)));
  }
  if (source.size > sampleSize) {
    chunks.push(await source.readRange(Math.max(0, source.size - sampleSize), Math.min(sampleSize, source.size)));
  }

  // Two independent 32-bit FNV-1a lanes mixed with size for a 64-hex-char deterministic ID
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  let h3 = (source.size >>> 0) ^ 0x9e3779b9;
  let h4 = Math.floor(source.size / 4294967296) ^ 0x85ebca6b;

  for (const chunk of chunks) {
    for (let i = 0; i < chunk.byteLength; i++) {
      const b = chunk[i];
      h1 ^= b;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= (b + (i & 0xff)) & 0xff;
      h2 = Math.imul(h2, 0x01000193);
      h3 = Math.imul(h3 ^ b, 0x85ebca6b);
      h4 = Math.imul(h4 ^ ((b << 3) | (b >>> 5)), 0xc2b2ae35);
    }
  }

  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
  return `${hex(h1)}${hex(h2)}${hex(h3)}${hex(h4)}${hex(h1 ^ h3)}${hex(h2 ^ h4)}${hex(h1 + h4)}${hex(h2 + h3)}`;
}
