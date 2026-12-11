import { createTwoFilesPatch } from 'diff';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import {
  blobToRandomAccessSource,
  bufferToRandomAccessSource,
  computeFastArchiveFingerprint,
  extractZipEntry,
  MAX_APK_SIZE_BYTES,
  readZipCentralDirectory,
  type RandomAccessSource,
  type StreamingZipEntry,
} from '../utils/streamingZip';
import {
  clearMemoryBlobCache,
  copyLargeBlob,
  deleteLargeBlob,
  getLargeBlob,
  moveLargeBlob,
  storeLargeBlob,
} from './apkBlobStore';
import {
  buildCompactApkSnapshot,
  type CloudApkRecord,
  type CloudWorkspaceFileRecord,
  type CompactApkAiSnapshot,
} from '../utils/cloudSyncHelpers';
import type {
  ApkAnalysisReport,
  ApkDexClassInfo,
  ApkLayoutNode,
  ApkLayoutScreen,
  ApkResourceEntry,
  ArchiveEntryInfo,
  ArchiveInspection,
  CheckpointRecord,
  DetectedRuntime,
  ExecutionResult,
  FileEntry,
  FileProperties,
  ProjectAuditReport,
  ProjectIndexMap,
  RecycleBinEntry,
  StagedPatch,
  StorageBreakdown,
  TapToCodeTrace,
} from '../types/workstation';

const STORAGE_KEY = 'ai_manager_local_workstation_v2';
const APK_SNAPSHOT_STORAGE_KEY = 'ai_manager_apk_snapshots_v1';
const MAX_STORAGE_BYTES = 4_500_000;
const BLOB_STORE_THRESHOLD_BYTES = 512_000; // Store binary files > 512 KB (and all APKs) in IndexedDB instead of localStorage

interface LocalFsNode {
  path: string;
  isDirectory: boolean;
  /** UTF-8 string for text files, or base64 string when isBinary === true (empty when storedInBlobDb === true) */
  content: string;
  isBinary: boolean;
  storedInBlobDb?: boolean;
  size: number;
  createdAt: string;
  modifiedAt: string;
}

interface LocalRecycleItem {
  entry: RecycleBinEntry;
  nodes: LocalFsNode[];
}

interface LocalCheckpointItem {
  record: CheckpointRecord;
  nodes: LocalFsNode[];
}

interface LocalWorkstationState {
  nodes: Record<string, LocalFsNode>;
  recycleBin: LocalRecycleItem[];
  checkpoints: LocalCheckpointItem[];
  patches: StagedPatch[];
  executionHistory: ExecutionResult[];
}

const ARCHIVE_EXTS = new Set(['.zip', '.tar', '.gz', '.tgz', '.jar', '.aab', '.apks', '.xapk', '.7z', '.rar']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico', '.svg']);
const CODE_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.kt', '.kts', '.java', '.xml', '.smali',
  '.html', '.htm', '.css', '.scss', '.json', '.jsonc', '.yaml', '.yml', '.toml', '.sql', '.sh',
  '.c', '.cpp', '.h', '.hpp', '.rs', '.go', '.dart', '.cs', '.swift', '.gradle', '.pro', '.md',
]);
const BINARY_EXTS = new Set([
  '.apk', '.dex', '.arsc', '.so', '.bin', '.exe', '.dll', '.pdf', '.mp3', '.mp4',
  '.wasm', '.class', '.zip', '.gz', '.png', '.jpg', '.jpeg',
]);

const BASE_DIRS = ['projects', 'apks', 'archives'];

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

function normalizePath(raw = ''): string {
  const cleaned = raw.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!cleaned) return '';
  const parts: string[] = [];
  for (const part of cleaned.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      throw new Error(`Path traversal blocked: "${raw}" escapes workspace root.`);
    }
    parts.push(part);
  }
  return parts.join('/');
}

function parentOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx === -1 ? '' : relPath.slice(0, idx);
}

function baseName(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx === -1 ? relPath : relPath.slice(idx + 1);
}

function extName(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx <= 0 ? '' : name.slice(idx).toLowerCase();
}

function classifyMimeCategory(name: string, isDirectory: boolean): FileEntry['mimeCategory'] {
  if (isDirectory) return 'folder';
  const ext = extName(name);
  if (ext === '.apk') return 'apk';
  if (ARCHIVE_EXTS.has(ext)) return 'archive';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (CODE_EXTS.has(ext)) return 'code';
  if (BINARY_EXTS.has(ext)) return 'binary';
  return 'text';
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function nodeToBytes(node: LocalFsNode): Uint8Array {
  return node.isBinary ? base64ToBytes(node.content) : textEncoder.encode(node.content);
}

function fnv1aHex(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= bytes[bytes.length - 1 - i];
    h2 = Math.imul(h2, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function createEmptyState(): LocalWorkstationState {
  const now = new Date().toISOString();
  const nodes: Record<string, LocalFsNode> = {};
  for (const dir of BASE_DIRS) {
    nodes[dir] = {
      path: dir,
      isDirectory: true,
      content: '',
      isBinary: false,
      size: 0,
      createdAt: now,
      modifiedAt: now,
    };
  }
  return {
    nodes,
    recycleBin: [],
    checkpoints: [],
    patches: [],
    executionHistory: [],
  };
}

let memoryState: LocalWorkstationState | null = null;
const analyzedLocalApks = new Map<string, { report: ApkAnalysisReport; apkPath: string }>();
let apkSnapshotsCache: Record<string, CompactApkAiSnapshot> | null = null;

function loadApkSnapshots(): Record<string, CompactApkAiSnapshot> {
  if (apkSnapshotsCache) return apkSnapshotsCache;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(APK_SNAPSHOT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, CompactApkAiSnapshot>;
        if (parsed && typeof parsed === 'object') {
          apkSnapshotsCache = parsed;
          return apkSnapshotsCache;
        }
      }
    }
  } catch {
    // ignore corrupted cache
  }
  apkSnapshotsCache = {};
  return apkSnapshotsCache;
}

function persistApkSnapshots(map: Record<string, CompactApkAiSnapshot>): void {
  apkSnapshotsCache = map;
  try {
    if (typeof localStorage !== 'undefined') {
      // Keep at most 12 recent APK snapshots to stay well within localStorage quota
      const entries = Object.entries(map)
        .sort((a, b) => (b[1].analyzedAt || '').localeCompare(a[1].analyzedAt || ''))
        .slice(0, 12);
      const trimmed: Record<string, CompactApkAiSnapshot> = Object.fromEntries(entries);
      apkSnapshotsCache = trimmed;
      const serialized = JSON.stringify(trimmed);
      if (serialized.length <= 1_800_000) {
        localStorage.setItem(APK_SNAPSHOT_STORAGE_KEY, serialized);
      }
    }
  } catch {
    // keep in memory if quota is tight
  }
}

function loadState(): LocalWorkstationState {
  if (memoryState) return memoryState;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<LocalWorkstationState>;
        const base = createEmptyState();
        memoryState = {
          nodes: { ...base.nodes, ...(parsed.nodes || {}) },
          recycleBin: Array.isArray(parsed.recycleBin) ? parsed.recycleBin : [],
          checkpoints: Array.isArray(parsed.checkpoints) ? parsed.checkpoints : [],
          patches: Array.isArray(parsed.patches) ? parsed.patches : [],
          executionHistory: Array.isArray(parsed.executionHistory) ? parsed.executionHistory : [],
        };
        return memoryState;
      }
    }
  } catch {
    // Fall back to fresh in-memory state
  }
  memoryState = createEmptyState();
  return memoryState;
}

function persistState(state: LocalWorkstationState): void {
  memoryState = state;
  try {
    if (typeof localStorage !== 'undefined') {
      const serialized = JSON.stringify(state);
      if (serialized.length <= MAX_STORAGE_BYTES) {
        localStorage.setItem(STORAGE_KEY, serialized);
      } else {
        // Evict bulky recycle bin / checkpoint inline content if approaching quota so active files ALWAYS save
        const leanState: LocalWorkstationState = {
          ...state,
          recycleBin: state.recycleBin.slice(0, 5),
          checkpoints: state.checkpoints.slice(0, 5),
          executionHistory: state.executionHistory.slice(0, 15),
        };
        const leanSerialized = JSON.stringify(leanState);
        if (leanSerialized.length <= MAX_STORAGE_BYTES) {
          localStorage.setItem(STORAGE_KEY, leanSerialized);
        }
      }
    }
  } catch {
    // Keep working in memory if localStorage quota is exceeded
  }
}

export function resetLocalWorkstationForTests(): void {
  memoryState = createEmptyState();
  analyzedLocalApks.clear();
  apkSnapshotsCache = {};
  clearMemoryBlobCache();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(APK_SNAPSHOT_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

function ensureDir(state: LocalWorkstationState, dirPath: string): void {
  const norm = normalizePath(dirPath);
  if (!norm) return;
  const parts = norm.split('/');
  let acc = '';
  const now = new Date().toISOString();
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    const existing = state.nodes[acc];
    if (existing && !existing.isDirectory) {
      throw new Error(`Cannot create folder "${acc}": a file with that name already exists.`);
    }
    if (!existing) {
      state.nodes[acc] = {
        path: acc,
        isDirectory: true,
        content: '',
        isBinary: false,
        size: 0,
        createdAt: now,
        modifiedAt: now,
      };
    }
  }
}

function toFileEntry(node: LocalFsNode): FileEntry {
  const name = baseName(node.path);
  return {
    name,
    path: node.path,
    isDirectory: node.isDirectory,
    size: node.isDirectory ? 0 : node.size,
    modifiedAt: node.modifiedAt,
    extension: node.isDirectory ? '' : extName(name),
    permissions: node.isDirectory ? 'drwxr-xr-x' : '-rw-r--r--',
    isHidden: name.startsWith('.'),
    isSymlink: false,
    mimeCategory: classifyMimeCategory(name, node.isDirectory),
  };
}

function getLocalRuntimes(): DetectedRuntime[] {
  return [
    {
      id: 'browser-js',
      name: 'On-Device JavaScript Sandbox',
      command: 'js',
      available: true,
      version: 'WebView ES2022',
      languages: ['javascript'],
      sandboxed: true,
    },
    {
      id: 'nodejs',
      name: 'Host Node.js Runtime',
      command: 'node',
      available: false,
      version: null,
      languages: ['javascript', 'typescript'],
      sandboxed: true,
    },
    {
      id: 'python3',
      name: 'Host Python 3 Runtime',
      command: 'python3',
      available: false,
      version: null,
      languages: ['python'],
      sandboxed: true,
    },
    {
      id: 'gcc',
      name: 'Host GCC Compiler',
      command: 'gcc',
      available: false,
      version: null,
      languages: ['c', 'cpp'],
      sandboxed: true,
    },
  ];
}

// ============================================================================
// LIGHTWEIGHT CLIENT-SIDE BINARY AXML & DEX INSPECTOR (FOR UPLOADED APKs)
// ============================================================================
function decodeAxmlMinimal(bytes: Uint8Array): { xml: string; sourceKind: 'decoded-axml' | 'plain-xml' } {
  if (bytes.length < 8) {
    return { xml: textDecoder.decode(bytes), sourceKind: 'plain-xml' };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint16(0, true);
  if (magic !== 0x0003) {
    return { xml: textDecoder.decode(bytes), sourceKind: 'plain-xml' };
  }

  const strings: string[] = [];
  let pos = 8;
  const lines: string[] = ['<?xml version="1.0" encoding="utf-8"?>'];
  const stack: string[] = [];

  while (pos + 8 <= bytes.length) {
    const chunkType = view.getUint16(pos, true);
    const headerSize = view.getUint16(pos + 2, true);
    const chunkSize = view.getUint32(pos + 4, true);
    if (chunkSize < 8 || pos + chunkSize > bytes.length) break;

    if (chunkType === 0x0001 && pos + 28 <= bytes.length) {
      const strCount = view.getUint32(pos + 8, true);
      const flags = view.getUint32(pos + 16, true);
      const stringsStart = view.getUint32(pos + 20, true);
      const isUtf8 = (flags & 0x00000100) !== 0;

      for (let i = 0; i < strCount; i++) {
        const offPos = pos + headerSize + i * 4;
        if (offPos + 4 > bytes.length) break;
        const strOff = view.getUint32(offPos, true);
        let p = pos + stringsStart + strOff;
        if (p >= bytes.length) {
          strings.push('');
          continue;
        }
        if (isUtf8) {
          const charLen = bytes[p++];
          if (charLen & 0x80) p++;
          let byteLen = bytes[p++];
          if (byteLen & 0x80) byteLen = ((byteLen & 0x7f) << 8) | bytes[p++];
          strings.push(textDecoder.decode(bytes.subarray(p, Math.min(bytes.length, p + byteLen))));
        } else {
          let charLen = view.getUint16(p, true);
          p += 2;
          if (charLen & 0x8000) {
            charLen = ((charLen & 0x7fff) << 16) | view.getUint16(p, true);
            p += 2;
          }
          let out = '';
          for (let c = 0; c < charLen && p + 1 < bytes.length; c++) {
            out += String.fromCharCode(view.getUint16(p, true));
            p += 2;
          }
          strings.push(out);
        }
      }
    } else if (chunkType === 0x0102 && pos + 36 <= bytes.length) {
      const nameIdx = view.getUint32(pos + 20, true);
      const attrCount = view.getUint16(pos + 28, true);
      const tag = strings[nameIdx] || `Node_${nameIdx}`;
      const indent = '  '.repeat(stack.length);
      const attrs: string[] = [];
      let attrPos = pos + 36;
      for (let i = 0; i < attrCount && attrPos + 20 <= pos + chunkSize; i++) {
        const attrNsIdx = view.getInt32(attrPos, true);
        const attrNameIdx = view.getUint32(attrPos + 4, true);
        const rawValIdx = view.getInt32(attrPos + 8, true);
        const valType = bytes[attrPos + 15];
        const valData = view.getInt32(attrPos + 16, true);
        const attrName = strings[attrNameIdx] || `attr_${i}`;
        const nsPrefix = attrNsIdx >= 0 && strings[attrNsIdx]?.includes('android') ? 'android:' : '';
        let val = '';
        if (rawValIdx >= 0 && rawValIdx < strings.length) {
          val = strings[rawValIdx];
        } else if (valType === 0x03 && valData >= 0 && valData < strings.length) {
          val = strings[valData];
        } else if (valType === 0x12) {
          val = valData !== 0 ? 'true' : 'false';
        } else if (valType === 0x01) {
          val = `@0x${(valData >>> 0).toString(16)}`;
        } else {
          val = String(valData);
        }
        attrs.push(`${nsPrefix}${attrName}="${val.replace(/"/g, '&quot;')}"`);
        attrPos += 20;
      }
      lines.push(`${indent}<${tag}${attrs.length ? ' ' + attrs.join(' ') : ''}>`);
      stack.push(tag);
    } else if (chunkType === 0x0103 && pos + 24 <= bytes.length) {
      const nameIdx = view.getUint32(pos + 20, true);
      const tag = stack.pop() || strings[nameIdx] || 'Node';
      const indent = '  '.repeat(stack.length);
      lines.push(`${indent}</${tag}>`);
    }

    pos += chunkSize;
  }

  return { xml: lines.join('\n'), sourceKind: 'decoded-axml' };
}

function parseXmlAttributes(attrString: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const regex = /([a-zA-Z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(attrString)) !== null) {
    attrs[match[1]] = match[2];
  }
  return attrs;
}

function parseXmlToLayoutTree(xml: string): ApkLayoutNode {
  const tokens = xml.match(/<\/?[a-zA-Z0-9_.:-]+[^>]*>/g) ?? [];
  let idCounter = 1;
  const root: ApkLayoutNode = {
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
  };
  const stack: ApkLayoutNode[] = [root];

  for (const token of tokens) {
    if (token.startsWith('<?') || token.startsWith('<!')) continue;
    if (token.startsWith('</')) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const selfClosing = token.endsWith('/>');
    const tagMatch = token.match(/^<([a-zA-Z0-9_.:-]+)/);
    if (!tagMatch) continue;
    const viewClass = tagMatch[1];
    const attrs = parseXmlAttributes(token);
    const rawId = attrs['android:id'] || attrs.id || null;
    const node: ApkLayoutNode = {
      id: `node_${idCounter++}`,
      viewClass,
      resourceId: rawId,
      resourceIdHex: rawId?.startsWith('@0x') ? rawId.slice(1) : null,
      text: attrs['android:text'] || attrs.text || null,
      hint: attrs['android:hint'] || attrs.hint || null,
      contentDescription: attrs['android:contentDescription'] || null,
      onClick: attrs['android:onClick'] || attrs.onClick || null,
      layoutWidth: attrs['android:layout_width'] || 'match_parent',
      layoutHeight: attrs['android:layout_height'] || 'wrap_content',
      orientation: attrs['android:orientation'],
      background: attrs['android:background'],
      textColor: attrs['android:textColor'],
      bounds: { x: 12, y: (idCounter - 1) * 48, w: 296, h: 44 },
      attributes: attrs,
      children: [],
    };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  return root.children[0] ?? root;
}

function parseDexMinimal(name: string, bytes: Uint8Array): ApkAnalysisReport['dexFiles'][number] {
  const version = bytes.length >= 7 ? textDecoder.decode(bytes.subarray(4, 7)) : 'unknown';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 112 || textDecoder.decode(bytes.subarray(0, 4)) !== 'dex\n') {
    return {
      name,
      version,
      fileSize: bytes.length,
      stringCount: 0,
      typeCount: 0,
      methodCount: 0,
      classCount: 0,
      strings: [],
      classes: [],
    };
  }

  const stringIdsSize = Math.min(view.getUint32(56, true), 20_000);
  const stringIdsOff = view.getUint32(60, true);
  const typeIdsSize = Math.min(view.getUint32(64, true), 10_000);
  const typeIdsOff = view.getUint32(68, true);
  const methodIdsSize = Math.min(view.getUint32(88, true), 20_000);
  const methodIdsOff = view.getUint32(92, true);
  const classDefsSize = Math.min(view.getUint32(96, true), 5_000);
  const classDefsOff = view.getUint32(100, true);

  const readUleb = (offset: number): { value: number; next: number } => {
    let result = 0;
    let shift = 0;
    let p = offset;
    while (p < bytes.length && shift < 35) {
      const b = bytes[p++];
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    return { value: result >>> 0, next: p };
  };

  const strings: string[] = [];
  for (let i = 0; i < stringIdsSize; i++) {
    const pos = stringIdsOff + i * 4;
    if (pos + 4 > bytes.length) break;
    const dataOff = view.getUint32(pos, true);
    if (dataOff >= bytes.length) {
      strings.push('');
      continue;
    }
    const { next } = readUleb(dataOff);
    let end = next;
    while (end < bytes.length && bytes[end] !== 0) end++;
    strings.push(textDecoder.decode(bytes.subarray(next, end)));
  }

  const types: string[] = [];
  for (let i = 0; i < typeIdsSize; i++) {
    const pos = typeIdsOff + i * 4;
    if (pos + 4 > bytes.length) break;
    const strIdx = view.getUint32(pos, true);
    types.push(strings[strIdx] || '');
  }

  const methodsByType = new Map<number, string[]>();
  for (let i = 0; i < methodIdsSize; i++) {
    const pos = methodIdsOff + i * 8;
    if (pos + 8 > bytes.length) break;
    const classIdx = view.getUint16(pos, true);
    const nameIdx = view.getUint32(pos + 4, true);
    const list = methodsByType.get(classIdx) ?? [];
    if (list.length < 40) list.push(strings[nameIdx] || `method_${i}`);
    methodsByType.set(classIdx, list);
  }

  const classes: ApkDexClassInfo[] = [];
  for (let i = 0; i < Math.min(classDefsSize, 300); i++) {
    const pos = classDefsOff + i * 32;
    if (pos + 16 > bytes.length) break;
    const classIdx = view.getUint32(pos, true);
    const superIdx = view.getUint32(pos + 8, true);
    const descriptor = types[classIdx] || `LClass_${i};`;
    const className = descriptor.startsWith('L') && descriptor.endsWith(';')
      ? descriptor.slice(1, -1).replace(/\//g, '.')
      : descriptor;
    const lastDot = className.lastIndexOf('.');
    const packageName = lastDot === -1 ? '' : className.slice(0, lastDot);
    const superClass = types[superIdx]?.startsWith('L')
      ? types[superIdx].slice(1, -1).replace(/\//g, '.')
      : 'java.lang.Object';
    const methodNames = methodsByType.get(classIdx) ?? [];
    const reconstructedSmali = [
      `.class public ${descriptor}`,
      `.super ${types[superIdx] || 'Ljava/lang/Object;'}`,
      '',
      ...methodNames.map((m) => `.method public ${m}()V\n    return-void\n.end method`),
    ].join('\n');
    const reconstructedPseudoJava = [
      `public class ${className.split('.').pop() || 'Class'} extends ${superClass.split('.').pop() || 'Object'} {`,
      ...methodNames.map((m) => `    public void ${m}() { /* Dalvik bytecode in ${name} */ }`),
      '}',
    ].join('\n');
    classes.push({
      descriptor,
      className,
      packageName,
      superClass,
      methods: methodNames.map((m) => ({ name: m, prototype: '()V', accessFlags: 'public' })),
      fields: [],
      referencedStrings: [],
      reconstructedSmali,
      reconstructedPseudoJava,
    });
  }

  return {
    name,
    version,
    fileSize: bytes.length,
    stringCount: strings.length,
    typeCount: types.length,
    methodCount: methodIdsSize,
    classCount: classes.length,
    strings: strings.slice(0, 200),
    classes,
  };
}

function findLayoutNode(node: ApkLayoutNode, targetId: string): ApkLayoutNode | null {
  if (node.id === targetId) return node;
  for (const child of node.children) {
    const found = findLayoutNode(child, targetId);
    if (found) return found;
  }
  return null;
}

// ============================================================================
// PUBLIC ON-DEVICE STANDALONE WORKSTATION API
// ============================================================================
export const localWorkstation = {
  getOverview() {
    const state = loadState();
    const projectEntries = Object.values(state.nodes)
      .filter((n) => n.isDirectory && parentOf(n.path) === 'projects')
      .map(toFileEntry)
      .sort((a, b) => a.name.localeCompare(b.name));

    const apks = Object.values(state.nodes)
      .filter((n) => !n.isDirectory && /\.(apk|apks|xapk)$/i.test(n.path))
      .map((n) => ({
        path: n.path,
        name: baseName(n.path),
        size: n.size,
        modifiedAt: n.modifiedAt,
      }))
      .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));

    return {
      stats: {
        projectCount: projectEntries.length,
        projects: projectEntries,
        apkCount: apks.length,
        apks,
        checkpointCount: state.checkpoints.length,
        pendingPatches: state.patches.filter((p) => p.status === 'pending').length,
        auditCount: 0,
        latestAudit: null as ProjectAuditReport | null,
      },
      storage: localWorkstation.analyzeStorage(),
      runtimes: getLocalRuntimes(),
      executionHistory: state.executionHistory.slice(0, 20),
      activeModel: 'gemini-3.5-flash-lite',
      apiKeyConfigured: false,
    };
  },

  listFiles(
    path = '',
    opts: { hidden?: boolean; sortBy?: string; sortDir?: string; filter?: string } = {},
  ): { path: string; parentPath: string | null; entries: FileEntry[] } {
    const state = loadState();
    const norm = normalizePath(path);
    if (norm && (!state.nodes[norm] || !state.nodes[norm].isDirectory)) {
      throw new Error(`Directory not found: "${norm}"`);
    }

    let entries = Object.values(state.nodes)
      .filter((n) => parentOf(n.path) === norm)
      .map(toFileEntry);

    if (!opts.hidden) {
      entries = entries.filter((e) => !e.isHidden);
    }
    if (opts.filter?.trim()) {
      const q = opts.filter.trim().toLowerCase();
      entries = entries.filter((e) => e.name.toLowerCase().includes(q));
    }

    const dir = opts.sortDir === 'desc' ? -1 : 1;
    entries.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      if (opts.sortBy === 'size') return (a.size - b.size) * dir;
      if (opts.sortBy === 'modified') return a.modifiedAt.localeCompare(b.modifiedAt) * dir;
      return a.name.localeCompare(b.name) * dir;
    });

    return {
      path: norm || '/',
      parentPath: norm ? parentOf(norm) || '/' : null,
      entries,
    };
  },

  readFile(path: string) {
    const state = loadState();
    const norm = normalizePath(path);
    const node = state.nodes[norm];
    if (!node || node.isDirectory) {
      throw new Error(`File not found: "${norm || path}"`);
    }
    const lineEnding: 'LF' | 'CRLF' = !node.isBinary && node.content.includes('\r\n') ? 'CRLF' : 'LF';
    return {
      path: node.path,
      content: node.isBinary ? '' : node.content,
      size: node.size,
      modifiedAt: node.modifiedAt,
      lineEnding,
      isBinary: node.isBinary,
    };
  },

  readFileBytes(path: string): Uint8Array {
    const state = loadState();
    const norm = normalizePath(path);
    const node = state.nodes[norm];
    if (!node || node.isDirectory) {
      throw new Error(`File not found: "${norm || path}"`);
    }
    return nodeToBytes(node);
  },

  async readFileBytesAsync(path: string): Promise<Uint8Array> {
    const state = loadState();
    const norm = normalizePath(path);
    const node = state.nodes[norm];
    if (!node || node.isDirectory) {
      throw new Error(`File not found: "${norm || path}"`);
    }
    if (node.storedInBlobDb) {
      const blob = await getLargeBlob(norm);
      if (!blob) {
        throw new Error(`Binary content for "${norm}" is not cached on this device.`);
      }
      return new Uint8Array(await blob.arrayBuffer());
    }
    return nodeToBytes(node);
  },

  writeFile(path: string, content: string) {
    const state = loadState();
    const norm = normalizePath(path);
    if (!norm) throw new Error('File path is required.');
    const parent = parentOf(norm);
    if (parent) ensureDir(state, parent);
    const now = new Date().toISOString();
    const existing = state.nodes[norm];
    if (existing?.isDirectory) {
      throw new Error(`Cannot overwrite directory "${norm}" with a file.`);
    }
    const size = textEncoder.encode(content).length;
    state.nodes[norm] = {
      path: norm,
      isDirectory: false,
      content,
      isBinary: false,
      size,
      createdAt: existing?.createdAt ?? now,
      modifiedAt: now,
    };
    persistState(state);
    return { path: norm, size, modifiedAt: now };
  },

  createEntry(parentPath: string, name: string, type: 'file' | 'folder', content = '') {
    const state = loadState();
    const cleanName = name.trim().replace(/^\/+|\/+$/g, '');
    if (!cleanName || cleanName.includes('/') || cleanName === '.' || cleanName === '..') {
      throw new Error('Invalid entry name.');
    }
    const parent = normalizePath(parentPath);
    if (parent) ensureDir(state, parent);
    const fullPath = parent ? `${parent}/${cleanName}` : cleanName;
    if (state.nodes[fullPath]) {
      throw new Error(`"${fullPath}" already exists.`);
    }
    const now = new Date().toISOString();
    if (type === 'folder') {
      state.nodes[fullPath] = {
        path: fullPath,
        isDirectory: true,
        content: '',
        isBinary: false,
        size: 0,
        createdAt: now,
        modifiedAt: now,
      };
    } else {
      state.nodes[fullPath] = {
        path: fullPath,
        isDirectory: false,
        content,
        isBinary: false,
        size: textEncoder.encode(content).length,
        createdAt: now,
        modifiedAt: now,
      };
    }
    persistState(state);
    return { path: fullPath };
  },

  renameEntry(path: string, newName: string) {
    const state = loadState();
    const norm = normalizePath(path);
    if (!norm) throw new Error('Cannot rename workspace root.');
    const cleanNew = newName.trim();
    if (!cleanNew || cleanNew.includes('/') || cleanNew === '.' || cleanNew === '..') {
      throw new Error('Invalid target name.');
    }
    const node = state.nodes[norm];
    if (!node) throw new Error(`Entry not found: "${norm}"`);
    const parent = parentOf(norm);
    const nextPath = parent ? `${parent}/${cleanNew}` : cleanNew;
    if (state.nodes[nextPath]) throw new Error(`"${nextPath}" already exists.`);

    const now = new Date().toISOString();
    const affected = Object.keys(state.nodes).filter((p) => p === norm || p.startsWith(`${norm}/`));
    const snapshots = loadApkSnapshots();
    let snapshotsChanged = false;
    for (const oldKey of affected) {
      const suffix = oldKey.slice(norm.length);
      const targetKey = `${nextPath}${suffix}`;
      const existingNode = state.nodes[oldKey];
      state.nodes[targetKey] = {
        ...existingNode,
        path: targetKey,
        modifiedAt: now,
      };
      delete state.nodes[oldKey];
      if (existingNode.storedInBlobDb) {
        void moveLargeBlob(oldKey, targetKey).catch(() => {});
      }
      if (snapshots[oldKey]) {
        snapshots[targetKey] = { ...snapshots[oldKey], originalPath: targetKey, fileName: baseName(targetKey) };
        delete snapshots[oldKey];
        snapshotsChanged = true;
      }
    }
    if (snapshotsChanged) persistApkSnapshots(snapshots);
    persistState(state);
    return { path: nextPath };
  },

  transferEntry(sourcePath: string, destDir: string, mode: 'copy' | 'move') {
    const state = loadState();
    const src = normalizePath(sourcePath);
    const dest = normalizePath(destDir);
    const srcNode = state.nodes[src];
    if (!srcNode) throw new Error(`Source not found: "${src}"`);
    if (dest) ensureDir(state, dest);
    const targetRoot = dest ? `${dest}/${baseName(src)}` : baseName(src);
    if (targetRoot === src || targetRoot.startsWith(`${src}/`)) {
      throw new Error('Cannot copy or move a folder into itself.');
    }

    const now = new Date().toISOString();
    const affected = Object.keys(state.nodes).filter((p) => p === src || p.startsWith(`${src}/`));
    const snapshots = loadApkSnapshots();
    let snapshotsChanged = false;
    for (const oldKey of affected) {
      const suffix = oldKey.slice(src.length);
      const targetKey = `${targetRoot}${suffix}`;
      const existingNode = state.nodes[oldKey];
      state.nodes[targetKey] = {
        ...existingNode,
        path: targetKey,
        modifiedAt: now,
      };
      if (existingNode.storedInBlobDb) {
        void (mode === 'move' ? moveLargeBlob(oldKey, targetKey) : copyLargeBlob(oldKey, targetKey)).catch(() => {});
      }
      if (snapshots[oldKey]) {
        snapshots[targetKey] = { ...snapshots[oldKey], originalPath: targetKey, fileName: baseName(targetKey) };
        if (mode === 'move') delete snapshots[oldKey];
        snapshotsChanged = true;
      }
      if (mode === 'move') {
        delete state.nodes[oldKey];
      }
    }
    if (snapshotsChanged) persistApkSnapshots(snapshots);
    persistState(state);
    return { path: targetRoot };
  },

  deleteEntry(path: string, permanent = false): { deleted: boolean; recycleEntry?: RecycleBinEntry } {
    const state = loadState();
    const norm = normalizePath(path);
    if (!norm || BASE_DIRS.includes(norm)) {
      throw new Error('Cannot delete root workspace directories.');
    }
    const rootNode = state.nodes[norm];
    if (!rootNode) throw new Error(`Entry not found: "${norm}"`);

    const affectedKeys = Object.keys(state.nodes).filter((p) => p === norm || p.startsWith(`${norm}/`));
    const snapshotNodes = affectedKeys.map((k) => ({ ...state.nodes[k] }));
    const snapshots = loadApkSnapshots();
    let snapshotsChanged = false;
    for (const k of affectedKeys) {
      const node = state.nodes[k];
      delete state.nodes[k];
      if (permanent && node?.storedInBlobDb) {
        void deleteLargeBlob(k).catch(() => {});
      }
      if (snapshots[k]) {
        delete snapshots[k];
        snapshotsChanged = true;
      }
    }
    if (snapshotsChanged) persistApkSnapshots(snapshots);

    let recycleEntry: RecycleBinEntry | undefined;
    if (!permanent) {
      const totalSize = snapshotNodes.reduce((sum, n) => sum + (n.isDirectory ? 0 : n.size), 0);
      recycleEntry = {
        id: `trash_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`,
        originalPath: norm,
        name: baseName(norm),
        isDirectory: rootNode.isDirectory,
        deletedAt: new Date().toISOString(),
        size: totalSize,
      };
      state.recycleBin.unshift({ entry: recycleEntry, nodes: snapshotNodes });
    }
    persistState(state);
    return { deleted: true, recycleEntry };
  },

  async getFileProperties(path: string): Promise<FileProperties> {
    const state = loadState();
    const norm = normalizePath(path);
    const node = state.nodes[norm];
    if (!node) throw new Error(`Entry not found: "${norm}"`);
    let digest = '';
    if (!node.isDirectory) {
      if (node.storedInBlobDb) {
        const blob = await getLargeBlob(norm);
        if (blob) {
          digest = await computeFastArchiveFingerprint(blobToRandomAccessSource(blob));
        } else {
          digest = loadApkSnapshots()[norm]?.sha256 || 'cloud-metadata-only';
        }
      } else {
        digest = fnv1aHex(nodeToBytes(node));
      }
    }
    return {
      ...toFileEntry(node),
      sha256: digest,
      md5: digest.slice(0, 32),
      createdAt: node.createdAt,
      lineCount: !node.isDirectory && !node.isBinary ? node.content.split(/\r?\n/).length : undefined,
      encoding: node.isBinary ? 'binary' : 'utf-8',
      isBinary: node.isBinary,
    };
  },

  searchFiles(q: string, basePath = '', content = true) {
    const state = loadState();
    const query = q.trim().toLowerCase();
    if (!query) return { matches: [] };
    const prefix = normalizePath(basePath);
    const matches: { path: string; name: string; isDirectory: boolean; matchLine?: number; snippet?: string }[] = [];

    for (const node of Object.values(state.nodes)) {
      if (prefix && node.path !== prefix && !node.path.startsWith(`${prefix}/`)) continue;
      const name = baseName(node.path);
      if (name.toLowerCase().includes(query)) {
        matches.push({ path: node.path, name, isDirectory: node.isDirectory });
        continue;
      }
      if (content && !node.isDirectory && !node.isBinary) {
        const lines = node.content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].toLowerCase().includes(query)) {
            matches.push({
              path: node.path,
              name,
              isDirectory: false,
              matchLine: i + 1,
              snippet: lines[i].trim().slice(0, 140),
            });
            break;
          }
        }
      }
      if (matches.length >= 100) break;
    }

    return { matches };
  },

  async readHex(path: string, offset = 0, length = 512) {
    const state = loadState();
    const norm = normalizePath(path);
    const node = state.nodes[norm];
    if (!node || node.isDirectory) throw new Error(`File not found: "${norm || path}"`);

    if (node.storedInBlobDb) {
      const blob = await getLargeBlob(norm);
      if (!blob) {
        throw new Error(`Binary data for "${norm}" is not cached locally on this device.`);
      }
      const safeOffset = Math.max(0, Math.min(offset, blob.size));
      const end = Math.min(blob.size, safeOffset + Math.max(1, length));
      const slice = new Uint8Array(await blob.slice(safeOffset, end).arrayBuffer());
      return {
        path: norm,
        totalSize: blob.size,
        offset: safeOffset,
        length: slice.length,
        bytes: Array.from(slice),
      };
    }

    const bytes = nodeToBytes(node);
    const safeOffset = Math.max(0, Math.min(offset, bytes.length));
    const slice = bytes.subarray(safeOffset, Math.min(bytes.length, safeOffset + Math.max(1, length)));
    return {
      path: norm,
      totalSize: bytes.length,
      offset: safeOffset,
      length: slice.length,
      bytes: Array.from(slice),
    };
  },

  async patchHex(path: string, offset: number, patchBytes: number[]) {
    const state = loadState();
    const norm = normalizePath(path);
    const node = state.nodes[norm];
    if (!node || node.isDirectory) throw new Error(`File not found: "${norm}"`);
    const existing = await localWorkstation.readFileBytesAsync(norm);
    const next = new Uint8Array(Math.max(existing.length, offset + patchBytes.length));
    next.set(existing, 0);
    patchBytes.forEach((b, i) => {
      next[offset + i] = b & 0xff;
    });
    const now = new Date().toISOString();
    const useBlobDb = node.storedInBlobDb || next.length > BLOB_STORE_THRESHOLD_BYTES;
    if (useBlobDb) {
      const copyBuf = new Uint8Array(next.byteLength);
      copyBuf.set(next);
      await storeLargeBlob(norm, new Blob([copyBuf.buffer], { type: 'application/octet-stream' }));
      state.nodes[norm] = {
        ...node,
        isBinary: true,
        storedInBlobDb: true,
        content: '',
        size: next.length,
        modifiedAt: now,
      };
    } else {
      state.nodes[norm] = {
        ...node,
        isBinary: true,
        storedInBlobDb: false,
        content: bytesToBase64(next),
        size: next.length,
        modifiedAt: now,
      };
    }
    persistState(state);
    return { path: norm, totalSize: next.length };
  },

  compareFiles(leftPath: string, rightPath: string) {
    const left = localWorkstation.readFile(leftPath);
    const right = localWorkstation.readFile(rightPath);
    const unifiedDiff = createTwoFilesPatch(left.path, right.path, left.content, right.content, 'Left', 'Right');
    return {
      left: { path: left.path, content: left.content },
      right: { path: right.path, content: right.content },
      unifiedDiff,
    };
  },

  async uploadFile(file: File, targetDir = 'projects') {
    if (file.size > MAX_APK_SIZE_BYTES) {
      throw new Error('File exceeds the 2 GB maximum upload limit.');
    }
    const dir = normalizePath(targetDir) || 'projects';
    const safeName = file.name.replace(/[/\\]/g, '_').trim() || 'uploaded_file.bin';
    const isApkLike = /\.(apk|apks|xapk)$/i.test(safeName);
    if (file.size > BLOB_STORE_THRESHOLD_BYTES || isApkLike) {
      const state = loadState();
      ensureDir(state, dir);
      const fullPath = `${dir}/${safeName}`;
      await storeLargeBlob(fullPath, file);
      const now = new Date().toISOString();
      state.nodes[fullPath] = {
        path: fullPath,
        isDirectory: false,
        isBinary: true,
        storedInBlobDb: true,
        content: '',
        size: file.size,
        createdAt: state.nodes[fullPath]?.createdAt ?? now,
        modifiedAt: now,
      };
      persistState(state);
      return { path: fullPath, size: file.size };
    }
    const buf = new Uint8Array(await file.arrayBuffer());
    return localWorkstation.saveUploadedBytes(file.name, buf, targetDir);
  },

  saveUploadedBytes(fileName: string, bytes: Uint8Array, targetDir = 'projects') {
    const state = loadState();
    const dir = normalizePath(targetDir) || 'projects';
    ensureDir(state, dir);
    const safeName = fileName.replace(/[/\\]/g, '_').trim() || 'uploaded_file.bin';
    const fullPath = `${dir}/${safeName}`;
    const sample = bytes.subarray(0, Math.min(bytes.length, 4096));
    const hasNull = sample.includes(0);
    const isBinary = hasNull || BINARY_EXTS.has(extName(safeName));
    const now = new Date().toISOString();
    state.nodes[fullPath] = {
      path: fullPath,
      isDirectory: false,
      isBinary,
      content: isBinary ? bytesToBase64(bytes) : textDecoder.decode(bytes),
      size: bytes.length,
      createdAt: state.nodes[fullPath]?.createdAt ?? now,
      modifiedAt: now,
    };
    persistState(state);
    return { path: fullPath, size: bytes.length };
  },

  listRecycleBin() {
    const state = loadState();
    return { entries: state.recycleBin.map((r) => r.entry) };
  },

  restoreRecycleBin(id: string) {
    const state = loadState();
    const idx = state.recycleBin.findIndex((r) => r.entry.id === id);
    if (idx === -1) throw new Error('Recycle bin item not found.');
    const item = state.recycleBin[idx];
    for (const node of item.nodes) {
      const parent = parentOf(node.path);
      if (parent) ensureDir(state, parent);
      state.nodes[node.path] = { ...node };
    }
    state.recycleBin.splice(idx, 1);
    persistState(state);
    return { restoredPath: item.entry.originalPath };
  },

  purgeRecycleBin(id?: string) {
    const state = loadState();
    const removed = id ? state.recycleBin.filter((r) => r.entry.id === id) : state.recycleBin;
    for (const item of removed) {
      for (const node of item.nodes) {
        if (node.storedInBlobDb) {
          void deleteLargeBlob(node.path).catch(() => {});
        }
      }
    }
    if (id) {
      state.recycleBin = state.recycleBin.filter((r) => r.entry.id !== id);
    } else {
      state.recycleBin = [];
    }
    persistState(state);
    return { ok: true };
  },

  analyzeStorage(): StorageBreakdown {
    const state = loadState();
    const files = Object.values(state.nodes).filter((n) => !n.isDirectory);
    const folderCount = Object.values(state.nodes).filter((n) => n.isDirectory).length;
    const categoryTotals = new Map<string, { bytes: number; count: number }>();

    for (const f of files) {
      const cat = classifyMimeCategory(baseName(f.path), false);
      const label =
        cat === 'code'
          ? 'Code & Scripts'
          : cat === 'apk'
            ? 'Android APKs'
            : cat === 'archive'
              ? 'Archives'
              : cat === 'image'
                ? 'Images'
                : cat === 'binary'
                  ? 'Binaries'
                  : 'Text & Docs';
      const prev = categoryTotals.get(label) ?? { bytes: 0, count: 0 };
      prev.bytes += f.size;
      prev.count += 1;
      categoryTotals.set(label, prev);
    }

    const totalBytes = files.reduce((s, f) => s + f.size, 0);
    return {
      totalBytes,
      fileCount: files.length,
      folderCount,
      categories: Array.from(categoryTotals.entries())
        .map(([label, v]) => ({ label, bytes: v.bytes, count: v.count }))
        .sort((a, b) => b.bytes - a.bytes),
      largestFiles: files
        .slice()
        .sort((a, b) => b.size - a.size)
        .slice(0, 10)
        .map((f) => ({ path: f.path, size: f.size })),
    };
  },

  listCheckpoints() {
    const state = loadState();
    return { checkpoints: state.checkpoints.map((c) => c.record) };
  },

  createCheckpoint(projectPath: string, label: string, description = '') {
    const state = loadState();
    const norm = normalizePath(projectPath);
    if (!norm || !state.nodes[norm]) {
      throw new Error(`Project folder not found: "${projectPath}"`);
    }
    const nodes = Object.values(state.nodes)
      .filter((n) => n.path === norm || n.path.startsWith(`${norm}/`))
      .map((n) => ({ ...n }));
    const fileNodes = nodes.filter((n) => !n.isDirectory);
    const totalBytes = fileNodes.reduce((sum, n) => sum + n.size, 0);
    const record: CheckpointRecord = {
      id: `cp_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`,
      label: label.trim() || 'Checkpoint',
      description: description.trim(),
      projectRoot: norm,
      createdAt: new Date().toISOString(),
      files: fileNodes.map((n) => n.path),
      totalBytes,
    };
    state.checkpoints.unshift({ record, nodes });
    persistState(state);
    return { checkpoint: record };
  },

  rollbackCheckpoint(checkpointId: string) {
    const state = loadState();
    const cp = state.checkpoints.find((c) => c.record.id === checkpointId);
    if (!cp) throw new Error('Checkpoint not found.');
    const root = cp.record.projectRoot;
    for (const key of Object.keys(state.nodes)) {
      if (key === root || key.startsWith(`${root}/`)) {
        delete state.nodes[key];
      }
    }
    for (const node of cp.nodes) {
      state.nodes[node.path] = { ...node };
    }
    persistState(state);
    return { checkpoint: cp.record };
  },

  getArchiveFormats() {
    return {
      formats: [
        { format: 'ZIP', extensions: ['.zip', '.jar', '.apk', '.aab', '.apks', '.xapk'], inspect: true, extract: true, create: true, edit: true, note: 'On-device ZIP / APK inspection, extraction, and creation via fflate.' },
        { format: 'TAR / GZ', extensions: ['.tar', '.gz', '.tgz'], inspect: false, extract: false, create: false, edit: false, note: 'Requires a connected backend server.' },
        { format: '7Z / RAR', extensions: ['.7z', '.rar'], inspect: false, extract: false, create: false, edit: false, note: 'Requires a connected backend server with system unpackers.' },
      ],
    };
  },

  async inspectArchive(path: string): Promise<ArchiveInspection> {
    const state = loadState();
    const norm = normalizePath(path);
    const node = state.nodes[norm];
    if (!node || node.isDirectory) throw new Error(`Archive not found: "${norm || path}"`);

    let source: RandomAccessSource;
    const blob = node.storedInBlobDb ? await getLargeBlob(norm) : null;
    if (blob) {
      source = blobToRandomAccessSource(blob);
    } else if (!node.storedInBlobDb) {
      source = bufferToRandomAccessSource(nodeToBytes(node));
    } else {
      throw new Error('Archive binary is not cached locally on this device.');
    }

    const zipEntries = await readZipCentralDirectory(source);
    let pathTraversalBlocked = 0;
    let totalUncompressed = 0;
    const entries: ArchiveEntryInfo[] = [];

    for (const ze of zipEntries) {
      const clean = ze.name.replace(/\\/g, '/');
      if (clean.includes('..') || clean.startsWith('/')) {
        pathTraversalBlocked++;
        continue;
      }
      totalUncompressed += ze.uncompressedSize;
      entries.push({
        path: clean,
        name: baseName(clean.replace(/\/$/, '')) || clean,
        isDirectory: ze.isDirectory,
        size: ze.uncompressedSize,
        compressedSize: ze.compressedSize,
        compressionRatio:
          ze.uncompressedSize > 0
            ? Math.max(0, Math.round((1 - ze.compressedSize / ze.uncompressedSize) * 100))
            : 0,
      });
    }

    const bombRisk = totalUncompressed > 50 * 1024 * 1024 || entries.length > 2000;
    return {
      archivePath: norm,
      format: /\.(apk|apks|xapk)$/i.test(norm) ? 'APK (ZIP)' : 'ZIP',
      entryCount: entries.length,
      totalUncompressedBytes: totalUncompressed,
      totalCompressedBytes: source.size,
      integrityValid: true,
      securityChecks: {
        pathTraversalBlocked,
        bombRisk,
        notes: bombRisk ? ['Archive exceeds on-device 50 MB / 2,000 entry guard.'] : ['Zip-slip and size checks passed.'],
      },
      entries: entries.slice(0, 1500),
    };
  },

  async extractArchive(archivePath: string, destDir: string) {
    const state = loadState();
    const bytes = await localWorkstation.readFileBytesAsync(archivePath);
    if (bytes.byteLength > 64 * 1024 * 1024) {
      throw new Error('Archive exceeds the 64 MB on-device extraction limit. Connect a backend server for larger extractions.');
    }
    const dest = normalizePath(destDir);
    if (!dest) throw new Error('Destination folder is required.');
    ensureDir(state, dest);
    const unzipped = unzipSync(bytes);
    let extractedFiles = 0;
    let skippedUnsafe = 0;

    for (const [entryPath, data] of Object.entries(unzipped)) {
      const clean = entryPath.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!clean || clean.includes('..')) {
        skippedUnsafe++;
        continue;
      }
      if (clean.endsWith('/')) {
        ensureDir(state, `${dest}/${clean.slice(0, -1)}`);
        continue;
      }
      const target = `${dest}/${clean}`;
      const parent = parentOf(target);
      if (parent) ensureDir(state, parent);
      const isBinary = data.subarray(0, Math.min(data.length, 4096)).includes(0) || BINARY_EXTS.has(extName(clean));
      const now = new Date().toISOString();
      const useBlobDb = isBinary && (data.length > BLOB_STORE_THRESHOLD_BYTES || /\.(apk|apks|xapk)$/i.test(clean));
      if (useBlobDb) {
        const copyBuf = new Uint8Array(data.byteLength);
        copyBuf.set(data);
        await storeLargeBlob(target, new Blob([copyBuf.buffer], { type: 'application/octet-stream' }));
        state.nodes[target] = {
          path: target,
          isDirectory: false,
          isBinary: true,
          storedInBlobDb: true,
          content: '',
          size: data.length,
          createdAt: now,
          modifiedAt: now,
        };
      } else {
        state.nodes[target] = {
          path: target,
          isDirectory: false,
          isBinary,
          content: isBinary ? bytesToBase64(data) : textDecoder.decode(data),
          size: data.length,
          createdAt: now,
          modifiedAt: now,
        };
      }
      extractedFiles++;
    }

    persistState(state);
    return { destination: dest, extractedFiles, skippedUnsafe };
  },

  async createArchive(sourcePaths: string[], outputPath: string, level: 0 | 1 | 6 | 9 = 6) {
    const state = loadState();
    const outNorm = normalizePath(outputPath);
    if (!outNorm) throw new Error('Output archive path is required.');
    const zipInput: Zippable = {};
    let fileCount = 0;

    for (const rawSrc of sourcePaths) {
      const src = normalizePath(rawSrc);
      const rootNode = state.nodes[src];
      if (!rootNode) throw new Error(`Source not found: "${rawSrc}"`);
      if (!rootNode.isDirectory) {
        zipInput[baseName(src)] = await localWorkstation.readFileBytesAsync(src);
        fileCount++;
      } else {
        const prefix = `${src}/`;
        for (const node of Object.values(state.nodes)) {
          if (!node.isDirectory && node.path.startsWith(prefix)) {
            const rel = node.path.slice(prefix.length);
            zipInput[`${baseName(src)}/${rel}`] = await localWorkstation.readFileBytesAsync(node.path);
            fileCount++;
          }
        }
      }
    }

    const zipped = zipSync(zipInput, { level });
    const parent = parentOf(outNorm);
    if (parent) ensureDir(state, parent);
    const now = new Date().toISOString();
    const useBlobDb = zipped.length > BLOB_STORE_THRESHOLD_BYTES;
    if (useBlobDb) {
      const copyBuf = new Uint8Array(zipped.byteLength);
      copyBuf.set(zipped);
      await storeLargeBlob(outNorm, new Blob([copyBuf.buffer], { type: 'application/zip' }));
      state.nodes[outNorm] = {
        path: outNorm,
        isDirectory: false,
        isBinary: true,
        storedInBlobDb: true,
        content: '',
        size: zipped.length,
        createdAt: state.nodes[outNorm]?.createdAt ?? now,
        modifiedAt: now,
      };
    } else {
      state.nodes[outNorm] = {
        path: outNorm,
        isDirectory: false,
        isBinary: true,
        content: bytesToBase64(zipped),
        size: zipped.length,
        createdAt: state.nodes[outNorm]?.createdAt ?? now,
        modifiedAt: now,
      };
    }
    persistState(state);
    return { archivePath: outNorm, fileCount, size: zipped.length };
  },

  hasEntry(path: string): boolean {
    try {
      const norm = normalizePath(path);
      if (!norm) return false;
      const state = loadState();
      return Boolean(state.nodes[norm]);
    } catch {
      return false;
    }
  },

  hasAnalyzedApk(apkId: string): boolean {
    return analyzedLocalApks.has(apkId);
  },

  cacheApkReport(report: ApkAnalysisReport): void {
    const norm = normalizePath(report.originalPath);
    if (!norm) return;
    analyzedLocalApks.set(report.id, { report, apkPath: norm });
    const snapshots = loadApkSnapshots();
    snapshots[norm] = buildCompactApkSnapshot(report);
    persistApkSnapshots(snapshots);
  },

  getApkSnapshot(apkPath: string): CompactApkAiSnapshot | null {
    const norm = normalizePath(apkPath);
    if (!norm) return null;
    for (const cached of analyzedLocalApks.values()) {
      if (cached.apkPath === norm) {
        return buildCompactApkSnapshot(cached.report);
      }
    }
    const snapshots = loadApkSnapshots();
    return snapshots[norm] ?? null;
  },

  getAllApkSnapshots(): CompactApkAiSnapshot[] {
    const byPath = new Map<string, CompactApkAiSnapshot>();
    const snapshots = loadApkSnapshots();
    for (const [k, v] of Object.entries(snapshots)) {
      byPath.set(k, v);
    }
    for (const cached of analyzedLocalApks.values()) {
      byPath.set(cached.apkPath, buildCompactApkSnapshot(cached.report));
    }
    return Array.from(byPath.values()).sort((a, b) => (b.analyzedAt || '').localeCompare(a.analyzedAt || ''));
  },

  getExportableFilesForCloud(): {
    path: string;
    isDirectory: boolean;
    isBinary: boolean;
    size: number;
    content: string;
    encoding: 'utf8' | 'base64' | 'metadata-only';
  }[] {
    const state = loadState();
    return Object.values(state.nodes)
      .filter((n) => !BASE_DIRS.includes(n.path))
      .map((n) => ({
        path: n.path,
        isDirectory: n.isDirectory,
        isBinary: n.isBinary,
        size: n.size,
        content: n.storedInBlobDb ? '' : n.content,
        encoding: n.isDirectory
          ? ('metadata-only' as const)
          : n.storedInBlobDb
            ? ('metadata-only' as const)
            : n.isBinary
              ? ('base64' as const)
              : ('utf8' as const),
      }));
  },

  hydrateFromCloud(files: CloudWorkspaceFileRecord[], apkRecords: CloudApkRecord[]): { restoredFiles: number; restoredApks: number } {
    const state = loadState();
    const snapshots = loadApkSnapshots();
    let restoredFiles = 0;
    let restoredApks = 0;

    for (const f of files) {
      let norm: string;
      try {
        norm = normalizePath(f.path);
      } catch {
        continue;
      }
      if (!norm || BASE_DIRS.includes(norm)) continue;
      const existing = state.nodes[norm];
      // Do not clobber a locally-cached binary blob or a newer local edit
      if (existing?.storedInBlobDb) continue;
      if (existing && existing.modifiedAt > f.updatedAt) continue;

      const parent = parentOf(norm);
      if (parent) ensureDir(state, parent);

      state.nodes[norm] = {
        path: norm,
        isDirectory: f.isDirectory,
        isBinary: f.isBinary,
        storedInBlobDb: f.isBinary && f.encoding === 'metadata-only',
        content: f.encoding === 'metadata-only' ? '' : f.content,
        size: f.size,
        createdAt: existing?.createdAt ?? f.updatedAt,
        modifiedAt: f.updatedAt,
      };
      restoredFiles++;
    }

    for (const rec of apkRecords) {
      let norm: string;
      try {
        norm = normalizePath(rec.path);
      } catch {
        continue;
      }
      if (!norm) continue;
      const parent = parentOf(norm);
      if (parent) ensureDir(state, parent);

      if (!state.nodes[norm]) {
        state.nodes[norm] = {
          path: norm,
          isDirectory: false,
          isBinary: true,
          storedInBlobDb: true,
          content: '',
          size: rec.fileSize,
          createdAt: rec.updatedAt,
          modifiedAt: rec.updatedAt,
        };
      }
      if (rec.summary && (!snapshots[norm] || (snapshots[norm].analyzedAt || '') <= (rec.summary.analyzedAt || ''))) {
        snapshots[norm] = rec.summary;
      }
      restoredApks++;
    }

    persistApkSnapshots(snapshots);
    persistState(state);
    return { restoredFiles, restoredApks };
  },

  async mirrorUploadedFile(file: File, targetPath: string): Promise<void> {
    if (file.size > MAX_APK_SIZE_BYTES) return;
    const norm = normalizePath(targetPath);
    if (!norm) return;
    const state = loadState();
    const parent = parentOf(norm);
    if (parent) ensureDir(state, parent);
    const isApkLike = /\.(apk|apks|xapk)$/i.test(norm);
    const now = new Date().toISOString();

    if (file.size > BLOB_STORE_THRESHOLD_BYTES || isApkLike) {
      await storeLargeBlob(norm, file);
      state.nodes[norm] = {
        path: norm,
        isDirectory: false,
        isBinary: true,
        storedInBlobDb: true,
        content: '',
        size: file.size,
        createdAt: state.nodes[norm]?.createdAt ?? now,
        modifiedAt: now,
      };
      persistState(state);
      return;
    }

    const buf = new Uint8Array(await file.arrayBuffer());
    const sample = buf.subarray(0, Math.min(buf.length, 4096));
    const isBinary = sample.includes(0) || BINARY_EXTS.has(extName(norm));
    state.nodes[norm] = {
      path: norm,
      isDirectory: false,
      isBinary,
      storedInBlobDb: false,
      content: isBinary ? bytesToBase64(buf) : textDecoder.decode(buf),
      size: buf.length,
      createdAt: state.nodes[norm]?.createdAt ?? now,
      modifiedAt: now,
    };
    persistState(state);
  },

  async mirrorUploadedApkFile(file: File, targetPath: string): Promise<void> {
    return localWorkstation.mirrorUploadedFile(file, targetPath);
  },

  listApks() {
    const state = loadState();
    const apks = Object.values(state.nodes)
      .filter((n) => !n.isDirectory && /\.(apk|apks|xapk)$/i.test(n.path))
      .map((n) => ({
        path: n.path,
        name: baseName(n.path),
        size: n.size,
        modifiedAt: n.modifiedAt,
      }))
      .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    return { apks };
  },

  async uploadApk(file: File) {
    if (file.size > MAX_APK_SIZE_BYTES) {
      throw new Error('APK exceeds the 2 GB maximum upload limit.');
    }
    const state = loadState();
    ensureDir(state, 'apks');
    const rawName = file.name.replace(/[/\\]/g, '_').trim() || 'uploaded.apk';
    const finalName = /\.(apk|apks|xapk)$/i.test(rawName) ? rawName : `${rawName}.apk`;
    const fullPath = `apks/${finalName}`;

    await storeLargeBlob(fullPath, file);
    const now = new Date().toISOString();
    state.nodes[fullPath] = {
      path: fullPath,
      isDirectory: false,
      isBinary: true,
      storedInBlobDb: true,
      content: '',
      size: file.size,
      createdAt: state.nodes[fullPath]?.createdAt ?? now,
      modifiedAt: now,
    };
    persistState(state);

    const { report } = await localWorkstation.analyzeApk(fullPath);
    return { path: fullPath, report };
  },

  async analyzeApk(apkPath: string): Promise<{ report: ApkAnalysisReport }> {
    const norm = normalizePath(apkPath);
    const state = loadState();
    const node = state.nodes[norm];
    const cachedSnap = loadApkSnapshots()[norm];
    if ((!node || node.isDirectory) && !cachedSnap) {
      throw new Error(`APK not found: "${apkPath}"`);
    }

    let source: RandomAccessSource | null = null;
    const blob = await getLargeBlob(norm);
    if (blob) {
      source = blobToRandomAccessSource(blob);
    } else if (node && !node.isDirectory && !node.storedInBlobDb) {
      source = bufferToRandomAccessSource(localWorkstation.readFileBytes(norm));
    }

    if (!source) {
      if (cachedSnap) {
        const reconstructed: ApkAnalysisReport = {
          id: cachedSnap.id,
          fileName: cachedSnap.fileName,
          originalPath: cachedSnap.originalPath,
          workingCopyPath: cachedSnap.originalPath,
          fileSize: cachedSnap.fileSize,
          sha256: cachedSnap.sha256,
          analyzedAt: cachedSnap.analyzedAt,
          manifest: cachedSnap.manifest,
          entries: cachedSnap.entries.map((e) => ({
            path: e.path,
            name: baseName(e.path.replace(/\/$/, '')) || e.path,
            isDirectory: e.isDirectory,
            size: e.size,
            compressedSize: e.size,
            compressionRatio: 0,
          })),
          architectures: cachedSnap.architectures,
          nativeLibraries: cachedSnap.nativeLibraries,
          dexFiles: cachedSnap.dexFiles,
          resources: cachedSnap.resources,
          layouts: cachedSnap.layouts.map((l) => ({
            ...l,
            rootNode: parseXmlToLayoutTree(l.rawXml),
          })),
          certificate: cachedSnap.certificate,
          limitations: [
            ...cachedSnap.limitations,
            'Restored from your cloud account snapshot. Manifest, layouts, resources, and DEX classes are available; re-import the raw APK file to repackage or inspect uncached binary entries.',
          ],
          obfuscationDetected: cachedSnap.obfuscationDetected,
        };
        analyzedLocalApks.set(reconstructed.id, { report: reconstructed, apkPath: norm });
        return { report: reconstructed };
      }
      throw new Error('APK binary handle is no longer cached in browser storage. Please re-import the APK from your device.');
    }

    const zipEntries = await readZipCentralDirectory(source);
    const entryMap = new Map<string, StreamingZipEntry>();
    for (const e of zipEntries) {
      entryMap.set(e.name, e);
    }

    const fingerprint = await computeFastArchiveFingerprint(source);
    const id = `apk_${fingerprint.slice(0, 12)}`;
    const limitations: string[] = [
      'Running in On-Device Standalone Mode: binary AXML, ZIP Central Directory, ARSC strings, and DEX class metadata are parsed locally using zero-OOM random-access slicing (supports APKs up to 2 GB).',
    ];

    const manifestMeta = entryMap.get('AndroidManifest.xml');
    if (!manifestMeta) {
      throw new Error('Archive does not contain AndroidManifest.xml — not a valid Android APK.');
    }
    const manifestBytes = await extractZipEntry(source, manifestMeta, 16 * 1024 * 1024);
    const decodedManifest = decodeAxmlMinimal(manifestBytes);
    const manifestAttrs = parseXmlAttributes(decodedManifest.xml.match(/<manifest\b[^>]*>/)?.[0] ?? '');
    const appAttrs = parseXmlAttributes(decodedManifest.xml.match(/<application\b[^>]*>/)?.[0] ?? '');
    const sdkAttrs = parseXmlAttributes(decodedManifest.xml.match(/<uses-sdk\b[^>]*>/)?.[0] ?? '');

    const permissions = Array.from(
      new Set(
        Array.from(
          decodedManifest.xml.matchAll(/<uses-permission\b[^>]*android:name="([^"]+)"/g),
          (m) => m[1],
        ),
      ),
    );
    const activityMap = new Map<string, { name: string; exported: boolean; isLauncher: boolean }>();
    for (const block of decodedManifest.xml.matchAll(/<activity\b([^>]*?)(?:\/>|>([\s\S]*?)<\/activity>)/g)) {
      const attrs = parseXmlAttributes(block[1] ?? '');
      const name = attrs['android:name'] || attrs.name;
      if (!name) continue;
      const body = block[2] ?? '';
      const isLauncher =
        body.includes('android.intent.action.MAIN') && body.includes('android.intent.category.LAUNCHER');
      const exported = attrs['android:exported'] === 'true' || (attrs['android:exported'] !== 'false' && isLauncher);
      activityMap.set(name, { name, exported, isLauncher });
    }
    const activities = Array.from(activityMap.values());
    const services = Array.from(
      decodedManifest.xml.matchAll(/<service\b[^>]*android:name="([^"]+)"/g),
      (m) => m[1],
    );
    const receivers = Array.from(
      decodedManifest.xml.matchAll(/<receiver\b[^>]*android:name="([^"]+)"/g),
      (m) => m[1],
    );
    const providers = Array.from(
      decodedManifest.xml.matchAll(/<provider\b[^>]*android:name="([^"]+)"/g),
      (m) => m[1],
    );

    const layouts: ApkLayoutScreen[] = [];
    const layoutMetas = zipEntries
      .filter((e) => !e.isDirectory && /^res\/layout[^/]*\/.+\.xml$/i.test(e.name))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 30);

    const launcherActivity = activities.find((a) => a.isLauncher)?.name ?? activities[0]?.name ?? null;
    for (const meta of layoutMetas) {
      try {
        const data = await extractZipEntry(source, meta, 4 * 1024 * 1024);
        const decoded = decodeAxmlMinimal(data);
        const screenName = baseName(meta.name).replace(/\.xml$/i, '');
        layouts.push({
          layoutFile: meta.name,
          screenName,
          linkedActivity: launcherActivity,
          rootNode: parseXmlToLayoutTree(decoded.xml),
          rawXml: decoded.xml,
        });
      } catch {
        // Skip unreadable layout
      }
    }

    const dexFiles: ApkAnalysisReport['dexFiles'] = [];
    const dexMetas = zipEntries
      .filter((e) => !e.isDirectory && /^classes\d*\.dex$/i.test(e.name))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 24);

    for (const meta of dexMetas) {
      try {
        const data = await extractZipEntry(source, meta, 48 * 1024 * 1024);
        dexFiles.push(parseDexMinimal(meta.name, data));
      } catch (err) {
        limitations.push(`Could not parse ${meta.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // Minimal resources.arsc global string pool extraction for on-device inspection
    const resources: ApkResourceEntry[] = [];
    const arscMeta = entryMap.get('resources.arsc');
    if (arscMeta && arscMeta.uncompressedSize <= 24 * 1024 * 1024) {
      try {
        const arscBytes = await extractZipEntry(source, arscMeta, 24 * 1024 * 1024);
        if (arscBytes.length >= 40) {
          const av = new DataView(arscBytes.buffer, arscBytes.byteOffset, arscBytes.byteLength);
          // Resource table header is 12 bytes, followed by global ResStringPool (chunkType 0x0001)
          const spOffset = av.getUint16(2, true);
          if (spOffset + 28 <= arscBytes.length && av.getUint16(spOffset, true) === 0x0001) {
            const spHeaderSize = av.getUint16(spOffset + 2, true);
            const strCount = Math.min(av.getUint32(spOffset + 8, true), 400);
            const flags = av.getUint32(spOffset + 16, true);
            const stringsStart = av.getUint32(spOffset + 20, true);
            const isUtf8 = (flags & 0x00000100) !== 0;
            for (let i = 0; i < strCount && resources.length < 150; i++) {
              const offPos = spOffset + spHeaderSize + i * 4;
              if (offPos + 4 > arscBytes.length) break;
              const strOff = av.getUint32(offPos, true);
              let p = spOffset + stringsStart + strOff;
              if (p >= arscBytes.length) continue;
              let val = '';
              if (isUtf8) {
                const cLen = arscBytes[p++];
                if (cLen & 0x80) p++;
                let bLen = arscBytes[p++];
                if (bLen & 0x80) bLen = ((bLen & 0x7f) << 8) | arscBytes[p++];
                val = textDecoder.decode(arscBytes.subarray(p, Math.min(arscBytes.length, p + bLen)));
              } else {
                let cLen = av.getUint16(p, true);
                p += 2;
                if (cLen & 0x8000) {
                  cLen = ((cLen & 0x7fff) << 16) | av.getUint16(p, true);
                  p += 2;
                }
                for (let c = 0; c < Math.min(cLen, 200) && p + 1 < arscBytes.length; c++) {
                  val += String.fromCharCode(av.getUint16(p, true));
                  p += 2;
                }
              }
              const trimmed = val.trim();
              if (trimmed && trimmed.length <= 240 && !trimmed.startsWith('res/')) {
                resources.push({
                  idHex: `0x7f0e${i.toString(16).padStart(4, '0')}`,
                  type: 'string',
                  name: `str_${i}`,
                  value: trimmed,
                  qualifier: 'default',
                });
              }
            }
          }
        }
      } catch {
        // Ignore non-standard ARSC layouts
      }
    }

    const allNames = zipEntries.map((e) => e.name);
    const nativeLibraries = allNames.filter((k) => k.startsWith('lib/') && k.endsWith('.so'));
    const architectures = Array.from(
      new Set(nativeLibraries.map((p) => p.split('/')[1]).filter(Boolean)),
    );
    const certMetas = zipEntries.filter((e) => e.name.startsWith('META-INF/') && /\.(RSA|DSA|EC|SF)$/i.test(e.name));
    let certFp: string | null = null;
    if (certMetas[0]) {
      try {
        const certBytes = await extractZipEntry(source, certMetas[0], 4 * 1024 * 1024);
        certFp = fnv1aHex(certBytes);
      } catch {
        certFp = null;
      }
    }

    const entries: ArchiveEntryInfo[] = zipEntries.map((e) => ({
      path: e.name,
      name: baseName(e.name.replace(/\/$/, '')) || e.name,
      isDirectory: e.isDirectory,
      size: e.uncompressedSize,
      compressedSize: e.compressedSize,
      compressionRatio:
        e.uncompressedSize > 0
          ? Math.max(0, Math.round((1 - e.compressedSize / e.uncompressedSize) * 100))
          : 0,
    }));

    const shortClassCount = dexFiles.reduce(
      (acc, d) =>
        acc +
        d.classes.filter((c) => {
          const simple = c.className.split('.').pop() || '';
          return simple.length <= 2;
        }).length,
      0,
    );
    const totalClassCount = dexFiles.reduce((acc, d) => acc + d.classes.length, 0);

    const report: ApkAnalysisReport = {
      id,
      fileName: baseName(norm),
      originalPath: norm,
      workingCopyPath: norm,
      fileSize: source.size,
      sha256: fingerprint,
      analyzedAt: new Date().toISOString(),
      manifest: {
        packageName: manifestAttrs.package || 'unknown.package',
        versionCode: manifestAttrs['android:versionCode'] || '0',
        versionName: manifestAttrs['android:versionName'] || '0.0',
        minSdkVersion: sdkAttrs['android:minSdkVersion'] || '?',
        targetSdkVersion: sdkAttrs['android:targetSdkVersion'] || '?',
        appLabel: appAttrs['android:label'] || baseName(norm),
        debuggable: appAttrs['android:debuggable'] === 'true',
        permissions,
        activities,
        services,
        receivers,
        providers,
        rawDecodedXml: decodedManifest.xml,
        sourceKind: decodedManifest.sourceKind,
      },
      entries,
      architectures,
      nativeLibraries,
      dexFiles,
      resources,
      layouts,
      certificate: {
        present: certMetas.length > 0,
        signatureScheme: certMetas.some((f) => f.name.endsWith('.RSA'))
          ? 'JAR / v1 (RSA)'
          : certMetas.length > 0
            ? 'JAR / v1'
            : 'Unsigned / v2+',
        signerEntry: certMetas[0]?.name ?? null,
        sha256Fingerprint: certFp,
        subjectSummary:
          certMetas.length > 0
            ? `Detected ${certMetas.map((m) => m.name).join(', ')}`
            : 'No V1 META-INF signature block detected.',
        note: 'Parsed locally in On-Device Mode.',
      },
      limitations,
      obfuscationDetected: totalClassCount >= 10 && shortClassCount / totalClassCount >= 0.35,
    };

    localWorkstation.cacheApkReport(report);
    return { report };
  },

  async readApkEntry(
    apkPath: string,
    entryPath: string,
  ): Promise<{
    entryPath: string;
    size: number;
    isBinary: boolean;
    decodedFromAxml: boolean;
    content: string;
  }> {
    const norm = normalizePath(apkPath);
    const state = loadState();
    const node = state.nodes[norm];
    if (!node || node.isDirectory) {
      throw new Error(`APK not found: "${apkPath}"`);
    }

    let source: RandomAccessSource;
    const blob = await getLargeBlob(norm);
    if (blob) {
      source = blobToRandomAccessSource(blob);
    } else if (!node.storedInBlobDb) {
      source = bufferToRandomAccessSource(localWorkstation.readFileBytes(norm));
    } else {
      throw new Error('APK binary handle is no longer cached in browser storage. Please re-import the APK from your device.');
    }

    const zipEntries = await readZipCentralDirectory(source);
    const meta = zipEntries.find((e) => e.name === entryPath);
    if (!meta) throw new Error(`Entry "${entryPath}" not found inside APK.`);
    if (meta.isDirectory) throw new Error(`"${entryPath}" is a directory.`);

    const bytes = await extractZipEntry(source, meta, 8 * 1024 * 1024);
    const isAxml = bytes.length >= 8 && bytes[0] === 0x03 && bytes[1] === 0x00 && bytes[2] === 0x08 && bytes[3] === 0x00;
    if (isAxml) {
      const decoded = decodeAxmlMinimal(bytes);
      return {
        entryPath,
        size: meta.uncompressedSize,
        isBinary: false,
        decodedFromAxml: decoded.sourceKind === 'decoded-axml',
        content: decoded.xml,
      };
    }

    const sample = bytes.subarray(0, Math.min(bytes.length, 4096));
    const hasNull = sample.includes(0);
    if (hasNull) {
      const preview = bytes.subarray(0, Math.min(bytes.length, 2048));
      const lines: string[] = [];
      for (let off = 0; off < preview.length; off += 16) {
        const slice = preview.subarray(off, off + 16);
        const hex = Array.from(slice)
          .map((b) => b.toString(16).padStart(2, '0'))
          .join(' ')
          .padEnd(47, ' ');
        const ascii = Array.from(slice)
          .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'))
          .join('');
        lines.push(`${off.toString(16).padStart(8, '0')}  ${hex}  ${ascii}`);
      }
      return {
        entryPath,
        size: meta.uncompressedSize,
        isBinary: true,
        decodedFromAxml: false,
        content: lines.join('\n') + (bytes.length > 2048 ? `\n\n... (${meta.uncompressedSize} bytes total)` : ''),
      };
    }

    const MAX_TEXT_CHARS = 350_000;
    const rawText = textDecoder.decode(bytes);
    const content =
      rawText.length > MAX_TEXT_CHARS
        ? `${rawText.slice(0, MAX_TEXT_CHARS)}\n\n/* ... truncated at ${MAX_TEXT_CHARS.toLocaleString()} characters (${meta.uncompressedSize.toLocaleString()} bytes total) */`
        : rawText;

    return {
      entryPath,
      size: meta.uncompressedSize,
      isBinary: false,
      decodedFromAxml: false,
      content,
    };
  },

  traceApkElement(apkId: string, layoutFile: string, nodeId: string): { trace: TapToCodeTrace } {
    const cached = analyzedLocalApks.get(apkId);
    if (!cached) throw new Error('Analyzed APK session not found. Re-select the APK first.');
    const screen = cached.report.layouts.find((l) => l.layoutFile === layoutFile);
    if (!screen) throw new Error(`Layout not found: "${layoutFile}"`);
    const node = findLayoutNode(screen.rootNode, nodeId);
    if (!node) throw new Error(`Layout element not found: "${nodeId}"`);

    const candidates: TapToCodeTrace['candidates'] = [];
    const onClick = node.onClick;
    const resIdName = (node.resourceId || '').replace(/^@\+?id\//, '').toLowerCase();

    for (const dex of cached.report.dexFiles) {
      for (const cls of dex.classes) {
        for (const method of cls.methods) {
          if (onClick && method.name === onClick) {
            candidates.push({
              className: cls.className,
              methodName: method.name,
              dexFile: dex.name,
              confidence: 'High',
              evidence: [`Exact android:onClick="${onClick}" match in ${cls.className}.${method.name}()`],
              smaliSnippet: cls.reconstructedSmali,
              pseudoJavaSnippet: cls.reconstructedPseudoJava,
            });
          } else if (resIdName && method.name.toLowerCase().includes(resIdName.replace(/^btn_/, ''))) {
            candidates.push({
              className: cls.className,
              methodName: method.name,
              dexFile: dex.name,
              confidence: 'Medium',
              evidence: [`Method name correlates with view ID "${node.resourceId}"`],
              smaliSnippet: cls.reconstructedSmali,
              pseudoJavaSnippet: cls.reconstructedPseudoJava,
            });
          }
        }
      }
    }

    return {
      trace: {
        apkId,
        screenName: screen.screenName,
        layoutFile,
        selectedElement: {
          id: node.id,
          viewClass: node.viewClass,
          resourceId: node.resourceId,
          resourceIdHex: node.resourceIdHex,
          text: node.text,
          onClick: node.onClick,
        },
        chain: [
          {
            stage: 'Layout Node',
            label: node.viewClass,
            detail: node.resourceId || node.text || node.id,
            status: 'verified',
          },
          {
            stage: 'Handler Resolution',
            label: candidates[0] ? `${candidates[0].className}.${candidates[0].methodName}` : 'No direct handler found',
            detail: candidates[0]?.evidence[0] || 'No matching android:onClick or ID-named DEX method found.',
            status: candidates.length > 0 ? 'candidate' : 'unresolved',
          },
        ],
        candidates,
        referencedResources: [],
        unresolvedRelationships: candidates.length === 0 ? ['No matching DEX handler method found for this element.'] : [],
        layoutXmlLine: null,
      },
    };
  },

  async repackageApk(
    apkId: string,
    modifications: { entryPath: string; content: string; encoding?: 'utf8' | 'axml' }[],
    signerAlias = 'aimanager-dev-key',
  ) {
    const cached = analyzedLocalApks.get(apkId);
    if (!cached) throw new Error('Analyzed APK session not found. Re-select the APK first.');

    let rawBytes: Uint8Array;
    const blob = await getLargeBlob(cached.apkPath);
    if (blob) {
      if (blob.size > 64 * 1024 * 1024) {
        throw new Error(
          `This APK is ${Math.round(blob.size / (1024 * 1024))} MB. Full reverse-engineering inspection supports up to 2 GB on-device, while in-memory ZIP repackaging supports APKs up to 64 MB in WebView.`,
        );
      }
      rawBytes = new Uint8Array(await blob.arrayBuffer());
    } else {
      rawBytes = localWorkstation.readFileBytes(cached.apkPath);
    }

    const entriesMap = unzipSync(rawBytes);
    const nextZip: Zippable = {};
    for (const [k, v] of Object.entries(entriesMap)) {
      nextZip[k] = v;
    }
    const compiledEntries: string[] = [];
    for (const mod of modifications) {
      const cleanEntry = mod.entryPath.replace(/^\/+/, '').trim();
      if (!cleanEntry || cleanEntry.includes('..')) continue;
      nextZip[cleanEntry] = textEncoder.encode(mod.content);
      compiledEntries.push(`${cleanEntry} (UTF-8)`);
    }

    const rebuilt = zipSync(nextZip, { level: 6 });
    const base = cached.report.fileName.replace(/\.(apk|apks|xapk)$/i, '');
    const outputPath = `apks/${base}_rebuilt_${Date.now()}.apk`;
    const state = loadState();
    ensureDir(state, 'apks');
    const now = new Date().toISOString();
    const copyBuf = new Uint8Array(rebuilt.byteLength);
    copyBuf.set(rebuilt);
    const rebuiltBlob = new Blob([copyBuf.buffer], { type: 'application/vnd.android.package-archive' });
    await storeLargeBlob(outputPath, rebuiltBlob);
    state.nodes[outputPath] = {
      path: outputPath,
      isDirectory: false,
      isBinary: true,
      storedInBlobDb: true,
      content: '',
      size: rebuilt.length,
      createdAt: now,
      modifiedAt: now,
    };
    persistState(state);

    return {
      outputPath,
      sha256: fnv1aHex(rebuilt),
      size: rebuilt.length,
      signedWith: `${signerAlias} (on-device unsigned working copy)`,
      originalPreserved: cached.report.originalPath,
      compiledEntries,
      warnings: [
        'Rebuilt locally on device. For full RSA/APK v2 cryptographic signing, connect a deployed backend server or sign with apksigner.',
      ],
    };
  },

  getRuntimes() {
    const state = loadState();
    return {
      runtimes: getLocalRuntimes(),
      history: state.executionHistory.slice(0, 20),
    };
  },

  executeFile(filePath: string): { result: ExecutionResult } {
    const state = loadState();
    const start = Date.now();
    const file = localWorkstation.readFile(filePath);
    const ext = extName(file.path);
    const id = `exec_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;

    if (ext !== '.js' && ext !== '.mjs' && ext !== '.cjs') {
      const result: ExecutionResult = {
        id,
        language: ext.replace(/^\./, '') || 'unknown',
        runtime: 'On-Device JS Sandbox',
        filePath: file.path,
        command: `run ${file.path}`,
        exitCode: 1,
        stdout: '',
        stderr: `On-Device Mode can execute JavaScript (.js) files directly. Connect a backend server to execute ${ext || 'native'} files.`,
        durationMs: Date.now() - start,
        timedOut: false,
        timestamp: new Date().toISOString(),
      };
      state.executionHistory.unshift(result);
      persistState(state);
      return { result };
    }

    const logs: string[] = [];
    const errors: string[] = [];
    const sandboxConsole = {
      log: (...args: unknown[]) => logs.push(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')),
      info: (...args: unknown[]) => logs.push(args.map(String).join(' ')),
      warn: (...args: unknown[]) => errors.push(`WARN: ${args.map(String).join(' ')}`),
      error: (...args: unknown[]) => errors.push(args.map(String).join(' ')),
    };

    let exitCode = 0;
    try {
      const fn = new Function('console', file.content);
      fn(sandboxConsole);
    } catch (err) {
      exitCode = 1;
      errors.push(err instanceof Error ? `${err.name}: ${err.message}` : String(err));
    }

    const result: ExecutionResult = {
      id,
      language: 'javascript',
      runtime: 'On-Device JS Sandbox',
      filePath: file.path,
      command: `js ${file.path}`,
      exitCode,
      stdout: logs.join('\n'),
      stderr: errors.join('\n'),
      durationMs: Math.max(1, Date.now() - start),
      timedOut: false,
      timestamp: new Date().toISOString(),
    };
    state.executionHistory.unshift(result);
    state.executionHistory = state.executionHistory.slice(0, 30);
    persistState(state);
    return { result };
  },

  runTerminal(command: string, cwd = ''): { result: ExecutionResult } {
    const start = Date.now();
    const state = loadState();
    const trimmed = command.trim();
    if (!trimmed) throw new Error('Enter a command to execute.');
    if (/[;&|`$<>]/.test(trimmed)) {
      throw new Error('Shell metacharacters (;, &, |, `, $, <, >) are blocked in confined terminal.');
    }

    const parts = trimmed.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((t) => t.replace(/^["']|["']$/g, '')) ?? [];
    const cmd = parts[0];
    const args = parts.slice(1);
    const normCwd = normalizePath(cwd);
    const resolveTarget = (arg?: string) => {
      if (!arg || arg === '.') return normCwd;
      if (arg.startsWith('/')) return normalizePath(arg);
      return normalizePath(normCwd ? `${normCwd}/${arg}` : arg);
    };

    let stdout = '';
    let stderr = '';
    let exitCode = 0;

    try {
      if (cmd === 'help') {
        stdout = 'On-Device Terminal commands: help, pwd, ls, cat, head, tail, wc, find, grep, mkdir, touch, rm, cp, mv, echo, date, node <file.js>';
      } else if (cmd === 'pwd') {
        stdout = `/workspace${normCwd ? `/${normCwd}` : ''}`;
      } else if (cmd === 'date') {
        stdout = new Date().toISOString();
      } else if (cmd === 'echo') {
        stdout = args.join(' ');
      } else if (cmd === 'ls') {
        const targetArg = args.find((a) => !a.startsWith('-'));
        const showAll = args.some((a) => a.startsWith('-') && a.includes('a'));
        const longFmt = args.some((a) => a.startsWith('-') && a.includes('l'));
        const listed = localWorkstation.listFiles(resolveTarget(targetArg), { hidden: showAll });
        stdout = listed.entries.length === 0
          ? '(empty directory)'
          : listed.entries
              .map((e) => (longFmt ? `${e.permissions} ${String(e.size).padStart(8)} ${e.name}${e.isDirectory ? '/' : ''}` : `${e.name}${e.isDirectory ? '/' : ''}`))
              .join('\n');
      } else if (cmd === 'cat') {
        if (!args[0]) throw new Error('Usage: cat <file>');
        const f = localWorkstation.readFile(resolveTarget(args[0]));
        stdout = f.isBinary ? `[binary file: ${f.size} bytes]` : f.content;
      } else if (cmd === 'head' || cmd === 'tail') {
        const target = args[args.length - 1];
        if (!target) throw new Error(`Usage: ${cmd} <file>`);
        const f = localWorkstation.readFile(resolveTarget(target));
        const lines = f.content.split(/\r?\n/);
        stdout = (cmd === 'head' ? lines.slice(0, 15) : lines.slice(-15)).join('\n');
      } else if (cmd === 'wc') {
        if (!args[0]) throw new Error('Usage: wc <file>');
        const f = localWorkstation.readFile(resolveTarget(args[0]));
        const lines = f.content ? f.content.split(/\r?\n/).length : 0;
        const words = f.content.trim() ? f.content.trim().split(/\s+/).length : 0;
        stdout = `${lines} lines  ${words} words  ${f.size} bytes  ${f.path}`;
      } else if (cmd === 'find') {
        const base = resolveTarget(args[0] && !args[0].startsWith('-') ? args[0] : '.');
        const all = Object.values(state.nodes)
          .filter((n) => !base || n.path === base || n.path.startsWith(`${base}/`))
          .map((n) => n.path)
          .sort();
        stdout = all.join('\n') || '(no matches)';
      } else if (cmd === 'grep') {
        if (!args[0]) throw new Error('Usage: grep <query> [path]');
        const { matches } = localWorkstation.searchFiles(args[0], resolveTarget(args[1]), true);
        stdout = matches.map((m) => `${m.path}${m.matchLine ? `:${m.matchLine}: ${m.snippet}` : ''}`).join('\n') || '(no matches)';
      } else if (cmd === 'mkdir') {
        if (!args[0]) throw new Error('Usage: mkdir <folder>');
        const full = resolveTarget(args[0]);
        ensureDir(state, full);
        persistState(state);
        stdout = `Created directory ${full}`;
      } else if (cmd === 'touch') {
        if (!args[0]) throw new Error('Usage: touch <file>');
        const full = resolveTarget(args[0]);
        if (!state.nodes[full]) {
          localWorkstation.writeFile(full, '');
        }
        stdout = `Updated ${full}`;
      } else if (cmd === 'rm') {
        const target = args.find((a) => !a.startsWith('-'));
        if (!target) throw new Error('Usage: rm <path>');
        localWorkstation.deleteEntry(resolveTarget(target), false);
        stdout = `Moved ${target} to Recycle Bin`;
      } else if (cmd === 'cp' || cmd === 'mv') {
        if (args.length < 2) throw new Error(`Usage: ${cmd} <source> <destDir>`);
        localWorkstation.transferEntry(resolveTarget(args[0]), resolveTarget(args[1]), cmd === 'cp' ? 'copy' : 'move');
        stdout = `${cmd === 'cp' ? 'Copied' : 'Moved'} ${args[0]} -> ${args[1]}`;
      } else if (cmd === 'node') {
        if (args[0] === '-v' || args[0] === '--version') {
          stdout = 'On-Device JS Sandbox (ES2022)';
        } else if (args[0]) {
          const { result } = localWorkstation.executeFile(resolveTarget(args[0]));
          return { result };
        } else {
          throw new Error('Usage: node <file.js>');
        }
      } else {
        exitCode = 127;
        stderr = `Command "${cmd}" is not available in On-Device Mode. Type "help" for local commands, or connect a remote backend server in Settings.`;
      }
    } catch (err) {
      exitCode = 1;
      stderr = err instanceof Error ? err.message : String(err);
    }

    const result: ExecutionResult = {
      id: `term_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
      language: 'shell',
      runtime: 'On-Device Terminal',
      filePath: null,
      command: trimmed,
      exitCode,
      stdout,
      stderr,
      durationMs: Math.max(1, Date.now() - start),
      timedOut: false,
      timestamp: new Date().toISOString(),
    };
    return { result };
  },

  inspectBuild(projectPath: string) {
    const state = loadState();
    const norm = normalizePath(projectPath);
    const files = Object.values(state.nodes).filter(
      (n) => !n.isDirectory && (!norm || n.path.startsWith(`${norm}/`)),
    );

    const detectedStack = new Set<string>();
    const runnableFiles: string[] = [];
    let entryHtml: string | null = null;

    for (const f of files) {
      const ext = extName(f.path);
      if (ext === '.html' || ext === '.htm') {
        detectedStack.add('Web (HTML/CSS/JS)');
        if (!entryHtml || f.path.endsWith('/index.html')) entryHtml = f.path;
      } else if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
        detectedStack.add('JavaScript');
        runnableFiles.push(f.path);
      } else if (ext === '.ts' || ext === '.tsx') {
        detectedStack.add('TypeScript');
      } else if (ext === '.py') {
        detectedStack.add('Python');
      } else if (ext === '.kt' || ext === '.java') {
        detectedStack.add('Android / Kotlin / Java');
      }
    }

    return {
      projectPath: norm || 'projects',
      detectedStack: Array.from(detectedStack),
      runnableFiles: runnableFiles.sort(),
      canPreviewWeb: Boolean(entryHtml),
      entryHtml,
      availableRuntimes: getLocalRuntimes(),
    };
  },

  getProjectIndex(projectPath = 'projects'): { index: ProjectIndexMap } {
    const state = loadState();
    const norm = normalizePath(projectPath);
    const nodes = Object.values(state.nodes).filter(
      (n) => !norm || n.path === norm || n.path.startsWith(`${norm}/`),
    );
    const files = nodes.filter((n) => !n.isDirectory);
    const folders = nodes.filter((n) => n.isDirectory);
    const langCounts = new Map<string, number>();
    const entryPoints: string[] = [];
    const configFiles: string[] = [];
    const apkFiles: string[] = [];

    for (const f of files) {
      const ext = extName(f.path);
      const name = baseName(f.path);
      const lang =
        ext === '.html' || ext === '.htm' ? 'HTML' :
        ext === '.css' ? 'CSS' :
        ext === '.js' || ext === '.mjs' ? 'JavaScript' :
        ext === '.ts' || ext === '.tsx' ? 'TypeScript' :
        ext === '.py' ? 'Python' :
        ext === '.kt' ? 'Kotlin' :
        ext === '.java' ? 'Java' :
        ext === '.json' ? 'JSON' :
        ext === '.xml' ? 'XML' :
        ext === '.md' ? 'Markdown' : 'Other';
      langCounts.set(lang, (langCounts.get(lang) ?? 0) + 1);
      if (/^(index\.html|main\.(ts|tsx|js|py|kt)|app\.(ts|tsx|js))$/i.test(name)) {
        entryPoints.push(f.path);
      }
      if (/^(package\.json|tsconfig\.json|build\.gradle|AndroidManifest\.xml)$/i.test(name)) {
        configFiles.push(f.path);
      }
      if (ext === '.apk') apkFiles.push(f.path);
    }

    return {
      index: {
        projectPath: norm || 'projects',
        indexedAt: new Date().toISOString(),
        totalFiles: files.length,
        totalFolders: folders.length,
        languages: Array.from(langCounts.entries())
          .map(([language, count]) => ({ language, count }))
          .sort((a, b) => b.count - a.count),
        entryPoints,
        configFiles,
        apkFiles,
        sampleTree: nodes.map((n) => (n.isDirectory ? `${n.path}/` : n.path)).sort().slice(0, 80),
      },
    };
  },

  listPatches() {
    const state = loadState();
    return { patches: state.patches };
  },

  stagePatch(payload: {
    filePath: string;
    modifiedContent: string;
    title: string;
    explanation: string;
    source?: 'gemini-agent' | 'apk-studio' | 'manual';
  }) {
    const state = loadState();
    const norm = normalizePath(payload.filePath);
    const existing = state.nodes[norm];
    const originalContent = existing && !existing.isDirectory && !existing.isBinary ? existing.content : '';
    const unifiedDiff = createTwoFilesPatch(norm, norm, originalContent, payload.modifiedContent, 'Original', 'Modified');
    let addedLines = 0;
    let removedLines = 0;
    for (const line of unifiedDiff.split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++')) addedLines++;
      else if (line.startsWith('-') && !line.startsWith('---')) removedLines++;
    }
    const patch: StagedPatch = {
      id: `patch_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
      filePath: norm,
      title: payload.title,
      explanation: payload.explanation,
      originalContent,
      modifiedContent: payload.modifiedContent,
      unifiedDiff,
      baseSha256: fnv1aHex(textEncoder.encode(originalContent)),
      conflictDetected: false,
      status: 'pending',
      createdAt: new Date().toISOString(),
      source: payload.source ?? 'manual',
      addedLines,
      removedLines,
    };
    state.patches.unshift(patch);
    persistState(state);
    return { patch };
  },

  resolvePatch(
    id: string,
    action: 'apply' | 'reject' | 'revert',
    force = false,
  ): { patch: StagedPatch; checkpointId?: string } {
    const state = loadState();
    const patch = state.patches.find((p) => p.id === id);
    if (!patch) throw new Error('Staged patch not found.');
    if (action === 'reject') {
      patch.status = 'rejected';
      persistState(state);
      return { patch };
    }
    if (action === 'revert') {
      localWorkstation.writeFile(patch.filePath, patch.originalContent);
      patch.status = 'reverted';
      persistState(state);
      return { patch };
    }
    const existing = state.nodes[patch.filePath];
    const currentHash = fnv1aHex(textEncoder.encode(existing && !existing.isBinary ? existing.content : ''));
    if (currentHash !== patch.baseSha256 && !force) {
      patch.conflictDetected = true;
      persistState(state);
      throw new Error('Conflict detected: file changed since patch was staged.');
    }
    let checkpointId: string | undefined;
    const parentDir = parentOf(patch.filePath);
    if (parentDir && state.nodes[parentDir]) {
      const cp = localWorkstation.createCheckpoint(parentDir, `Pre-patch: ${patch.title}`);
      checkpointId = cp.checkpoint.id;
    }
    localWorkstation.writeFile(patch.filePath, patch.modifiedContent);
    const refreshed = loadState();
    const updatedPatch = refreshed.patches.find((p) => p.id === id) ?? patch;
    updatedPatch.status = 'applied';
    updatedPatch.conflictDetected = false;
    persistState(refreshed);
    return { patch: updatedPatch, checkpointId };
  },

  buildLocalPreviewHtml(entryPath: string): string | null {
    const state = loadState();
    const norm = normalizePath(entryPath);
    const node = state.nodes[norm];
    if (!node || node.isDirectory || node.isBinary) return null;
    const baseDir = parentOf(norm);

    const resolveSibling = (ref: string): string | null => {
      if (/^(https?:|data:|\/\/)/i.test(ref)) return null;
      const cleanRef = ref.replace(/^\.\//, '');
      try {
        return normalizePath(baseDir ? `${baseDir}/${cleanRef}` : cleanRef);
      } catch {
        return null;
      }
    };

    let html = node.content;
    html = html.replace(/<link[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*\/?>/gi, (match, href: string) => {
      const target = resolveSibling(href);
      const cssNode = target ? state.nodes[target] : null;
      if (cssNode && !cssNode.isDirectory && !cssNode.isBinary) {
        return `<style>\n${cssNode.content}\n</style>`;
      }
      return match;
    });
    html = html.replace(/<script[^>]*src=["']([^"']+)["'][^>]*><\/script>/gi, (match, src: string) => {
      const target = resolveSibling(src);
      const jsNode = target ? state.nodes[target] : null;
      if (jsNode && !jsNode.isDirectory && !jsNode.isBinary) {
        return `<script>\n${jsNode.content}\n</script>`;
      }
      return match;
    });

    return html;
  },
};
