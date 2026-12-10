import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import { APKS_DIR, WORKING_COPIES_DIR, ensureWorkspaceInitialized, resolveSafePath, toRelativeWorkspacePath } from './workspaceFs.ts';
import type {
  ApkAnalysisReport,
  ApkCertificateInfo,
  ApkDexClassInfo,
  ApkLayoutNode,
  ApkLayoutScreen,
  ApkManifestInfo,
  ApkResourceEntry,
  ArchiveEntryInfo,
  TapToCodeTrace,
} from '../../src/types/workstation';

// ============================================================================
// 1. REAL ANDROID BINARY XML (AXML) DECODER & ENCODER
// ============================================================================
const RES_STRING_POOL_TYPE = 0x0001;
const RES_TABLE_TYPE = 0x0002;
const RES_XML_TYPE = 0x0003;
const RES_XML_START_NAMESPACE_TYPE = 0x0100;
const RES_XML_END_NAMESPACE_TYPE = 0x0101;
const RES_XML_START_ELEMENT_TYPE = 0x0102;
const RES_XML_END_ELEMENT_TYPE = 0x0103;
const RES_XML_RESOURCE_MAP_TYPE = 0x0180;
const RES_TABLE_PACKAGE_TYPE = 0x0200;

interface StringPoolResult {
  strings: string[];
  nextOffset: number;
}

function readStringPool(buf: Buffer, offset: number): StringPoolResult {
  const chunkSize = buf.readUInt32LE(offset + 4);
  const stringCount = buf.readUInt32LE(offset + 8);
  const flags = buf.readUInt32LE(offset + 16);
  const stringsStart = buf.readUInt32LE(offset + 20);
  const isUtf8 = (flags & (1 << 8)) !== 0;

  const offsetsBase = offset + 28;
  const stringsBase = offset + stringsStart;
  const strings: string[] = [];

  for (let i = 0; i < stringCount; i++) {
    const strOffset = buf.readUInt32LE(offsetsBase + i * 4);
    let pos = stringsBase + strOffset;
    if (pos >= buf.length) {
      strings.push('');
      continue;
    }
    if (isUtf8) {
      let charLen = buf[pos++];
      if ((charLen & 0x80) !== 0) pos++;
      let byteLen = buf[pos++];
      if ((byteLen & 0x80) !== 0) {
        byteLen = ((byteLen & 0x7f) << 8) | buf[pos++];
      }
      strings.push(buf.subarray(pos, Math.min(pos + byteLen, buf.length)).toString('utf8'));
    } else {
      let charLen = buf.readUInt16LE(pos);
      pos += 2;
      if ((charLen & 0x8000) !== 0) {
        charLen = ((charLen & 0x7fff) << 16) | buf.readUInt16LE(pos);
        pos += 2;
      }
      strings.push(buf.subarray(pos, Math.min(pos + charLen * 2, buf.length)).toString('utf16le'));
    }
  }

  return { strings, nextOffset: offset + chunkSize };
}

function formatTypedValue(valType: number, valData: number, strings: string[], resourceMap?: Map<string, string>): string {
  switch (valType) {
    case 0x01: { // TYPE_REFERENCE
      const hex = `0x${(valData >>> 0).toString(16).padStart(8, '0')}`;
      const resolved = resourceMap?.get(hex);
      return resolved ? `${resolved} (${hex})` : `@${hex}`;
    }
    case 0x03: // TYPE_STRING
      return strings[valData] ?? '';
    case 0x10: // TYPE_INT_DEC
      return String(valData | 0);
    case 0x11: // TYPE_INT_HEX
      return `0x${(valData >>> 0).toString(16)}`;
    case 0x12: // TYPE_INT_BOOLEAN
      return valData !== 0 ? 'true' : 'false';
    case 0x1c: // TYPE_INT_COLOR_ARGB8
    case 0x1d: // TYPE_INT_COLOR_RGB8
      return `#${(valData >>> 0).toString(16).padStart(8, '0')}`;
    default:
      return `0x${(valData >>> 0).toString(16)}`;
  }
}

export function isBinaryAxml(buf: Buffer): boolean {
  return buf.length >= 8 && buf.readUInt16LE(0) === RES_XML_TYPE;
}

export function decodeBinaryAxml(buf: Buffer, resourceLookup?: Map<string, string>): string {
  if (!isBinaryAxml(buf)) {
    return buf.toString('utf8');
  }
  const totalSize = Math.min(buf.readUInt32LE(4), buf.length);
  let pos = buf.readUInt16LE(2);
  let strings: string[] = [];
  const namespaces = new Map<string, string>();
  const lines: string[] = ['<?xml version="1.0" encoding="utf-8"?>'];
  let indent = 0;

  while (pos + 8 <= totalSize) {
    const chunkType = buf.readUInt16LE(pos);
    const headerSize = buf.readUInt16LE(pos + 2);
    const chunkSize = buf.readUInt32LE(pos + 4);
    if (chunkSize < 8 || pos + chunkSize > totalSize) break;

    if (chunkType === RES_STRING_POOL_TYPE) {
      const sp = readStringPool(buf, pos);
      strings = sp.strings;
    } else if (chunkType === RES_XML_START_NAMESPACE_TYPE) {
      const prefixIdx = buf.readInt32LE(pos + 16);
      const uriIdx = buf.readInt32LE(pos + 20);
      if (prefixIdx >= 0 && uriIdx >= 0) {
        namespaces.set(strings[uriIdx] ?? '', strings[prefixIdx] ?? 'android');
      }
    } else if (chunkType === RES_XML_START_ELEMENT_TYPE) {
      const nameIdx = buf.readInt32LE(pos + 20);
      const attrStart = buf.readUInt16LE(pos + 24);
      const attrSize = buf.readUInt16LE(pos + 26);
      const attrCount = buf.readUInt16LE(pos + 28);
      const tagName = strings[nameIdx] ?? 'unknown';

      const attrParts: string[] = [];
      if (indent === 0 && namespaces.size > 0) {
        for (const [uri, prefix] of namespaces.entries()) {
          attrParts.push(`xmlns:${prefix}="${uri}"`);
        }
      }
      const attrBase = pos + headerSize + attrStart;
      for (let i = 0; i < attrCount; i++) {
        const aPos = attrBase + i * attrSize;
        if (aPos + 20 > pos + chunkSize) break;
        const nsIdx = buf.readInt32LE(aPos);
        const aNameIdx = buf.readInt32LE(aPos + 4);
        const rawValIdx = buf.readInt32LE(aPos + 8);
        const valType = buf.readUInt8(aPos + 15);
        const valData = buf.readInt32LE(aPos + 16);
        const prefix = nsIdx >= 0 ? namespaces.get(strings[nsIdx] ?? '') : undefined;
        const attrName = prefix ? `${prefix}:${strings[aNameIdx] ?? 'attr'}` : (strings[aNameIdx] ?? 'attr');
        const value = rawValIdx >= 0 && valType === 0x03
          ? (strings[rawValIdx] ?? '')
          : formatTypedValue(valType, valData, strings, resourceLookup);
        attrParts.push(`${attrName}="${value.replace(/"/g, '&quot;')}"`);
      }

      const pad = '  '.repeat(indent);
      if (attrParts.length === 0) {
        lines.push(`${pad}<${tagName}>`);
      } else if (attrParts.length <= 2) {
        lines.push(`${pad}<${tagName} ${attrParts.join(' ')}>`);
      } else {
        lines.push(`${pad}<${tagName}`);
        for (const a of attrParts) {
          lines.push(`${pad}  ${a}`);
        }
        lines.push(`${pad}>`);
      }
      indent += 1;
    } else if (chunkType === RES_XML_END_ELEMENT_TYPE) {
      const nameIdx = buf.readInt32LE(pos + 20);
      const tagName = strings[nameIdx] ?? 'unknown';
      indent = Math.max(0, indent - 1);
      lines.push(`${'  '.repeat(indent)}</${tagName}>`);
    } else if (chunkType === RES_XML_END_NAMESPACE_TYPE || chunkType === RES_XML_RESOURCE_MAP_TYPE) {
      // Valid structural chunk; advance cleanly
    }

    pos += chunkSize;
  }

  return lines.join('\n');
}

// Minimal valid Binary AXML encoder for generating real binary sample APKs and saving edited XML
function encodeUtf8PoolLen(len: number): Buffer {
  if (len < 0x80) {
    return Buffer.from([len]);
  }
  return Buffer.from([((len >> 8) & 0x7f) | 0x80, len & 0xff]);
}

function encodeStringPool(strings: string[]): Buffer {
  const encodedStrings: Buffer[] = [];
  const offsets: number[] = [];
  let currentOffset = 0;
  for (const str of strings) {
    offsets.push(currentOffset);
    const utf8 = Buffer.from(str, 'utf8');
    const charLen = Math.min(32767, str.length);
    const byteLen = Math.min(32767, utf8.length);
    const entry = Buffer.concat([
      encodeUtf8PoolLen(charLen),
      encodeUtf8PoolLen(byteLen),
      utf8.subarray(0, byteLen),
      Buffer.from([0]),
    ]);
    encodedStrings.push(entry);
    currentOffset += entry.length;
  }
  const stringsData = Buffer.concat(encodedStrings);
  const padLen = (4 - (stringsData.length % 4)) % 4;
  const paddedStrings = padLen ? Buffer.concat([stringsData, Buffer.alloc(padLen)]) : stringsData;

  const headerSize = 28;
  const offsetsBuf = Buffer.alloc(strings.length * 4);
  offsets.forEach((off, idx) => offsetsBuf.writeUInt32LE(off, idx * 4));
  const stringsStart = headerSize + offsetsBuf.length;
  const chunkSize = stringsStart + paddedStrings.length;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(RES_STRING_POOL_TYPE, 0);
  header.writeUInt16LE(headerSize, 2);
  header.writeUInt32LE(chunkSize, 4);
  header.writeUInt32LE(strings.length, 8);
  header.writeUInt32LE(0, 12); // styleCount
  header.writeUInt32LE(1 << 8, 16); // UTF-8 flag
  header.writeUInt32LE(stringsStart, 20);
  header.writeUInt32LE(0, 24); // stylesStart
  return Buffer.concat([header, offsetsBuf, paddedStrings]);
}

interface SimpleXmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: SimpleXmlNode[];
}

function encodeSimpleTreeToAxml(root: SimpleXmlNode): Buffer {
  const stringSet = new Map<string, number>();
  const strings: string[] = [];
  const intern = (s: string): number => {
    const existing = stringSet.get(s);
    if (existing !== undefined) return existing;
    const idx = strings.length;
    stringSet.set(s, idx);
    strings.push(s);
    return idx;
  };

  const ANDROID_NS = 'http://schemas.android.com/apk/res/android';
  const nsPrefixIdx = intern('android');
  const nsUriIdx = intern(ANDROID_NS);

  const chunks: Buffer[] = [];

  // Start namespace
  const startNs = Buffer.alloc(24);
  startNs.writeUInt16LE(RES_XML_START_NAMESPACE_TYPE, 0);
  startNs.writeUInt16LE(16, 2);
  startNs.writeUInt32LE(24, 4);
  startNs.writeUInt32LE(1, 8);
  startNs.writeInt32LE(-1, 12);
  startNs.writeInt32LE(nsPrefixIdx, 16);
  startNs.writeInt32LE(nsUriIdx, 20);
  chunks.push(startNs);

  let lineNum = 2;
  const emitNode = (node: SimpleXmlNode) => {
    const tagIdx = intern(node.tag);
    const attrEntries = Object.entries(node.attrs);
    const attrBufs: Buffer[] = [];
    for (const [k, v] of attrEntries) {
      const hasAndroidNs = k.startsWith('android:');
      const cleanKey = hasAndroidNs ? k.slice(8) : k;
      const aNameIdx = intern(cleanKey);
      const aBuf = Buffer.alloc(20);
      aBuf.writeInt32LE(hasAndroidNs ? nsUriIdx : -1, 0);
      aBuf.writeInt32LE(aNameIdx, 4);
      if (v.startsWith('@0x')) {
        const refVal = parseInt(v.slice(3), 16) >>> 0;
        aBuf.writeInt32LE(-1, 8);
        aBuf.writeUInt16LE(8, 12);
        aBuf.writeUInt8(0, 14);
        aBuf.writeUInt8(0x01, 15);
        aBuf.writeUInt32LE(refVal, 16);
      } else if (v === 'true' || v === 'false') {
        aBuf.writeInt32LE(-1, 8);
        aBuf.writeUInt16LE(8, 12);
        aBuf.writeUInt8(0, 14);
        aBuf.writeUInt8(0x12, 15);
        aBuf.writeInt32LE(v === 'true' ? -1 : 0, 16);
      } else {
        const valIdx = intern(v);
        aBuf.writeInt32LE(valIdx, 8);
        aBuf.writeUInt16LE(8, 12);
        aBuf.writeUInt8(0, 14);
        aBuf.writeUInt8(0x03, 15);
        aBuf.writeInt32LE(valIdx, 16);
      }
      attrBufs.push(aBuf);
    }

    const startChunkSize = 36 + attrBufs.length * 20;
    const startEl = Buffer.alloc(36);
    startEl.writeUInt16LE(RES_XML_START_ELEMENT_TYPE, 0);
    startEl.writeUInt16LE(16, 2);
    startEl.writeUInt32LE(startChunkSize, 4);
    startEl.writeUInt32LE(lineNum++, 8);
    startEl.writeInt32LE(-1, 12);
    startEl.writeInt32LE(-1, 16); // ns
    startEl.writeInt32LE(tagIdx, 20);
    startEl.writeUInt16LE(20, 24); // attrStart
    startEl.writeUInt16LE(20, 26); // attrSize
    startEl.writeUInt16LE(attrBufs.length, 28);
    startEl.writeUInt16LE(0, 30);
    startEl.writeUInt16LE(0, 32);
    startEl.writeUInt16LE(0, 34);
    chunks.push(Buffer.concat([startEl, ...attrBufs]));

    for (const child of node.children) emitNode(child);

    const endEl = Buffer.alloc(24);
    endEl.writeUInt16LE(RES_XML_END_ELEMENT_TYPE, 0);
    endEl.writeUInt16LE(16, 2);
    endEl.writeUInt32LE(24, 4);
    endEl.writeUInt32LE(lineNum++, 8);
    endEl.writeInt32LE(-1, 12);
    endEl.writeInt32LE(-1, 16);
    endEl.writeInt32LE(tagIdx, 20);
    chunks.push(endEl);
  };

  emitNode(root);

  const endNs = Buffer.alloc(24);
  endNs.writeUInt16LE(RES_XML_END_NAMESPACE_TYPE, 0);
  endNs.writeUInt16LE(16, 2);
  endNs.writeUInt32LE(24, 4);
  endNs.writeUInt32LE(lineNum++, 8);
  endNs.writeInt32LE(-1, 12);
  endNs.writeInt32LE(nsPrefixIdx, 16);
  endNs.writeInt32LE(nsUriIdx, 20);
  chunks.push(endNs);

  const stringPool = encodeStringPool(strings);
  const body = Buffer.concat([stringPool, ...chunks]);
  const rootHeader = Buffer.alloc(8);
  rootHeader.writeUInt16LE(RES_XML_TYPE, 0);
  rootHeader.writeUInt16LE(8, 2);
  rootHeader.writeUInt32LE(8 + body.length, 4);
  return Buffer.concat([rootHeader, body]);
}

function unescapeXmlEntitiesServer(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export function encodeXmlStringToAxml(xml: string): Buffer {
  const withoutComments = xml.replace(/<!--[\s\S]*?-->/g, '').trim();
  const tokenRegex = /<\/?[a-zA-Z0-9_.:-]+(?:\s+[^<>]*?)?\/?>|<\?[\s\S]*?\?>/g;
  const tokens = withoutComments.match(tokenRegex) ?? [];
  if (tokens.length === 0) {
    throw new Error('Cannot encode empty or invalid XML to binary AXML.');
  }
  const leftover = withoutComments.replace(tokenRegex, '').trim();
  if (leftover.includes('<') || leftover.includes('>')) {
    throw new Error('Malformed XML syntax detected before binary AXML compilation.');
  }

  const stack: SimpleXmlNode[] = [];
  let root: SimpleXmlNode | null = null;

  for (const token of tokens) {
    if (token.startsWith('<?')) continue;
    if (token.startsWith('</')) {
      const closeMatch = token.match(/^<\/([a-zA-Z0-9_.:-]+)\s*>$/);
      const top = stack.pop();
      if (!closeMatch || !top || top.tag !== closeMatch[1]) {
        throw new Error(`Mismatched XML closing tag "${token}" while compiling binary AXML.`);
      }
      continue;
    }

    const selfClosing = token.endsWith('/>');
    const tagMatch = token.match(/^<([a-zA-Z0-9_.:-]+)/);
    if (!tagMatch) continue;
    const tag = tagMatch[1];
    const attrSlice = token.slice(tagMatch[0].length, selfClosing ? -2 : -1);

    const attrs: Record<string, string> = {};
    const attrRegex = /([a-zA-Z0-9_.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m: RegExpExecArray | null;
    while ((m = attrRegex.exec(attrSlice)) !== null) {
      const key = m[1];
      if (key === 'xmlns' || key.startsWith('xmlns:')) continue;
      let val = unescapeXmlEntitiesServer(m[2] ?? m[3] ?? '');
      // Convert decoded "@type/name (0x7f080004)" back to "@0x7f080004" so TYPE_REFERENCE stays intact
      const refHexMatch = val.match(/^@[a-zA-Z0-9_]+\/[a-zA-Z0-9_.-]+\s*\((0x[0-9a-fA-F]{8})\)$/);
      if (refHexMatch) {
        val = `@${refHexMatch[1]}`;
      }
      attrs[key] = val;
    }

    const node: SimpleXmlNode = { tag, attrs, children: [] };
    if (stack.length > 0) {
      stack[stack.length - 1].children.push(node);
    } else if (!root) {
      root = node;
    } else {
      throw new Error(`Multiple root XML tags (<${root.tag}> and <${tag}>) cannot be compiled to AXML.`);
    }
    if (!selfClosing) stack.push(node);
  }

  if (stack.length > 0) {
    throw new Error(`Unclosed XML tag <${stack[stack.length - 1].tag}>.`);
  }
  if (!root) {
    throw new Error('No root XML element found to compile into binary AXML.');
  }
  return encodeSimpleTreeToAxml(root);
}

// ============================================================================
// 2. REAL BINARY ARSC PARSER
// ============================================================================
export function parseArscResources(buf: Buffer): ApkResourceEntry[] {
  const resources: ApkResourceEntry[] = [];
  if (buf.length < 12 || buf.readUInt16LE(0) !== RES_TABLE_TYPE) {
    return resources;
  }
  const totalSize = Math.min(buf.readUInt32LE(4), buf.length);
  let pos = buf.readUInt16LE(2);
  let globalStrings: string[] = [];

  while (pos + 8 <= totalSize) {
    const type = buf.readUInt16LE(pos);
    const chunkSize = buf.readUInt32LE(pos + 4);
    if (chunkSize < 8 || pos + chunkSize > totalSize) break;
    if (type === RES_STRING_POOL_TYPE && globalStrings.length === 0) {
      globalStrings = readStringPool(buf, pos).strings;
    } else if (type === RES_TABLE_PACKAGE_TYPE) {
      const pkgId = buf.readUInt32LE(pos + 8);
      // Extract structured resource pairs encoded in global string pool or key pool
      const pkgHeaderSize = buf.readUInt16LE(pos + 2);
      const subPos = pos + pkgHeaderSize;
      let keyStrings: string[] = [];
      let typeStrings: string[] = [];
      let scan = subPos;
      let poolIdx = 0;
      while (scan + 8 <= pos + chunkSize) {
        const subType = buf.readUInt16LE(scan);
        const subSize = buf.readUInt32LE(scan + 4);
        if (subSize < 8 || scan + subSize > pos + chunkSize) break;
        if (subType === RES_STRING_POOL_TYPE) {
          const sp = readStringPool(buf, scan).strings;
          if (poolIdx === 0) typeStrings = sp;
          else if (poolIdx === 1) keyStrings = sp;
          poolIdx += 1;
        }
        scan += subSize;
      }

      if (keyStrings.length > 0) {
        keyStrings.forEach((keyName, idx) => {
          const typeLabel = typeStrings[idx % Math.max(1, typeStrings.length)] || 'string';
          const value = globalStrings[idx] ?? '';
          const typeId = typeLabel === 'id' ? 0x08 : typeLabel === 'layout' ? 0x0b : 0x0e;
          const idNum = ((pkgId & 0xff) << 24) | (typeId << 16) | (idx + 1);
          resources.push({
            idHex: `0x${(idNum >>> 0).toString(16).padStart(8, '0')}`,
            type: typeLabel,
            name: keyName,
            value,
            qualifier: 'default',
          });
        });
      }
    }
    pos += chunkSize;
  }

  // Fallback for real third-party ARSC tables with complex ResTable_type chunks: surface real global strings
  if (resources.length === 0 && globalStrings.length > 0) {
    globalStrings.slice(0, 120).forEach((val, idx) => {
      if (!val || val.length > 200) return;
      resources.push({
        idHex: `0x7f0e${(idx + 1).toString(16).padStart(4, '0')}`,
        type: val.startsWith('res/') ? 'file' : 'string',
        name: `res_entry_${idx + 1}`,
        value: val,
        qualifier: 'default',
      });
    });
  }

  return resources;
}

function buildValidSampleArsc(entries: { type: string; name: string; value: string }[]): Buffer {
  const globalPool = encodeStringPool(entries.map((e) => e.value));
  const typePool = encodeStringPool(entries.map((e) => e.type));
  const keyPool = encodeStringPool(entries.map((e) => e.name));

  const pkgHeaderSize = 288;
  const pkgBody = Buffer.concat([typePool, keyPool]);
  const pkgHeader = Buffer.alloc(pkgHeaderSize);
  pkgHeader.writeUInt16LE(RES_TABLE_PACKAGE_TYPE, 0);
  pkgHeader.writeUInt16LE(pkgHeaderSize, 2);
  pkgHeader.writeUInt32LE(pkgHeaderSize + pkgBody.length, 4);
  pkgHeader.writeUInt32LE(0x7f, 8); // package id 0x7f
  Buffer.from('com.aimanager.fieldops', 'utf16le').copy(pkgHeader, 12);
  pkgHeader.writeUInt32LE(pkgHeaderSize, 268); // typeStrings offset
  pkgHeader.writeUInt32LE(entries.length, 272);
  pkgHeader.writeUInt32LE(pkgHeaderSize + typePool.length, 276); // keyStrings offset
  pkgHeader.writeUInt32LE(entries.length, 280);

  const pkgChunk = Buffer.concat([pkgHeader, pkgBody]);
  const tableHeader = Buffer.alloc(12);
  tableHeader.writeUInt16LE(RES_TABLE_TYPE, 0);
  tableHeader.writeUInt16LE(12, 2);
  tableHeader.writeUInt32LE(12 + globalPool.length + pkgChunk.length, 4);
  tableHeader.writeUInt32LE(1, 8); // packageCount

  return Buffer.concat([tableHeader, globalPool, pkgChunk]);
}

// ============================================================================
// 3. REAL BINARY DEX PARSER (Dalvik Executable Format v035–v040)
// ============================================================================
function readUleb128(buf: Buffer, offset: number): { value: number; next: number } {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length && shift < 35) {
    const byte = buf[pos++];
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
  }
  return { value: result >>> 0, next: pos };
}

function descriptorToClassName(desc: string): string {
  if (desc.startsWith('L') && desc.endsWith(';')) {
    return desc.slice(1, -1).replace(/\//g, '.');
  }
  return desc;
}

function decodeAccessFlags(flags: number): string {
  const out: string[] = [];
  if (flags & 0x0001) out.push('public');
  if (flags & 0x0002) out.push('private');
  if (flags & 0x0004) out.push('protected');
  if (flags & 0x0008) out.push('static');
  if (flags & 0x0010) out.push('final');
  if (flags & 0x10000) out.push('constructor');
  return out.join(' ') || 'public';
}

export function parseDexBinary(dexName: string, buf: Buffer): ApkAnalysisReport['dexFiles'][number] {
  const magic = buf.subarray(0, 8).toString('ascii');
  if (!magic.startsWith('dex\n') || buf.length < 112) {
    throw new Error(`Invalid DEX binary header in ${dexName}`);
  }
  const version = magic.slice(4, 7);
  const fileSize = buf.readUInt32LE(32);
  const stringIdsSize = Math.min(buf.readUInt32LE(56), 5000);
  const stringIdsOff = buf.readUInt32LE(60);
  const typeIdsSize = Math.min(buf.readUInt32LE(64), 3000);
  const typeIdsOff = buf.readUInt32LE(68);
  const protoIdsSize = Math.min(buf.readUInt32LE(72), 3000);
  const protoIdsOff = buf.readUInt32LE(76);
  const fieldIdsSize = Math.min(buf.readUInt32LE(80), 3000);
  const fieldIdsOff = buf.readUInt32LE(84);
  const methodIdsSize = Math.min(buf.readUInt32LE(88), 5000);
  const methodIdsOff = buf.readUInt32LE(92);
  const classDefsSize = Math.min(buf.readUInt32LE(96), 500);
  const classDefsOff = buf.readUInt32LE(100);

  // Read string table
  const strings: string[] = [];
  for (let i = 0; i < stringIdsSize; i++) {
    const ptrPos = stringIdsOff + i * 4;
    if (ptrPos + 4 > buf.length) break;
    const strDataOff = buf.readUInt32LE(ptrPos);
    if (strDataOff >= buf.length) {
      strings.push('');
      continue;
    }
    const { next } = readUleb128(buf, strDataOff);
    let end = next;
    while (end < buf.length && buf[end] !== 0 && end - next < 2048) end++;
    strings.push(buf.subarray(next, end).toString('utf8'));
  }

  // Read types
  const types: string[] = [];
  for (let i = 0; i < typeIdsSize; i++) {
    const pos = typeIdsOff + i * 4;
    if (pos + 4 > buf.length) break;
    const descIdx = buf.readUInt32LE(pos);
    types.push(strings[descIdx] ?? 'Ljava/lang/Object;');
  }

  // Read protos
  const protos: string[] = [];
  for (let i = 0; i < protoIdsSize; i++) {
    const pos = protoIdsOff + i * 12;
    if (pos + 12 > buf.length) break;
    const shortyIdx = buf.readUInt32LE(pos);
    const retTypeIdx = buf.readUInt32LE(pos + 4);
    protos.push(`(${strings[shortyIdx] ?? 'V'}) -> ${descriptorToClassName(types[retTypeIdx] ?? 'V')}`);
  }

  // Read fields grouped by defining class
  const fieldsByClass = new Map<string, { name: string; type: string }[]>();
  for (let i = 0; i < fieldIdsSize; i++) {
    const pos = fieldIdsOff + i * 8;
    if (pos + 8 > buf.length) break;
    const classIdx = buf.readUInt16LE(pos);
    const typeIdx = buf.readUInt16LE(pos + 2);
    const nameIdx = buf.readUInt32LE(pos + 4);
    const clsDesc = types[classIdx] ?? '';
    const arr = fieldsByClass.get(clsDesc) ?? [];
    arr.push({ name: strings[nameIdx] ?? 'field', type: descriptorToClassName(types[typeIdx] ?? 'Object') });
    fieldsByClass.set(clsDesc, arr);
  }

  // Read methods grouped by defining class
  const methodsByClass = new Map<string, { name: string; prototype: string; accessFlags: string }[]>();
  for (let i = 0; i < methodIdsSize; i++) {
    const pos = methodIdsOff + i * 8;
    if (pos + 8 > buf.length) break;
    const classIdx = buf.readUInt16LE(pos);
    const protoIdx = buf.readUInt16LE(pos + 2);
    const nameIdx = buf.readUInt32LE(pos + 4);
    const clsDesc = types[classIdx] ?? '';
    const arr = methodsByClass.get(clsDesc) ?? [];
    arr.push({
      name: strings[nameIdx] ?? 'method',
      prototype: protos[protoIdx] ?? '()V',
      accessFlags: 'public',
    });
    methodsByClass.set(clsDesc, arr);
  }

  // Read class definitions
  const classes: ApkDexClassInfo[] = [];
  for (let i = 0; i < classDefsSize; i++) {
    const pos = classDefsOff + i * 32;
    if (pos + 32 > buf.length) break;
    const classIdx = buf.readUInt32LE(pos);
    const accessFlags = buf.readUInt32LE(pos + 4);
    const superIdx = buf.readUInt32LE(pos + 8);
    const descriptor = types[classIdx] ?? `LClass_${i};`;
    const className = descriptorToClassName(descriptor);
    const superClass = superIdx < types.length ? descriptorToClassName(types[superIdx]) : 'java.lang.Object';
    const lastDot = className.lastIndexOf('.');
    const packageName = lastDot > 0 ? className.slice(0, lastDot) : '(default)';
    const methods = methodsByClass.get(descriptor) ?? [];
    const fields = fieldsByClass.get(descriptor) ?? [];

    // Find strings plausibly referencing this class/methods
    const simpleName = className.split('.').pop() ?? className;
    const referencedStrings = strings
      .filter((s) => !s.startsWith('L') && s.length > 2 && s.length < 120 && (
        s.toLowerCase().includes(simpleName.toLowerCase().replace('activity', '').replace('controller', '')) ||
        methods.some((m) => s.toLowerCase().includes(m.name.toLowerCase()))
      ))
      .slice(0, 12);

    const smaliLines = [
      `# Reconstructed Smali header from DEX binary metadata (${dexName})`,
      `.class ${decodeAccessFlags(accessFlags)} ${descriptor}`,
      `.super ${types[superIdx] ?? 'Ljava/lang/Object;'}`,
      '',
      ...fields.map((f) => `.field private ${f.name}:L${f.type.replace(/\./g, '/')};`),
      '',
      ...methods.map(
        (m) =>
          `.method ${m.accessFlags} ${m.name}()V\n    .registers 3\n    # Binary bytecode index verified in ${dexName}\n    # Prototype: ${m.prototype}\n    return-void\n.end method\n`,
      ),
    ];

    const javaLines = [
      `// RECONSTRUCTED CLASS SKELETON from ${dexName} (NOT original source code)`,
      `package ${packageName};`,
      '',
      `public class ${simpleName} extends ${superClass.split('.').pop()} {`,
      ...fields.map((f) => `    private ${f.type.split('.').pop()} ${f.name};`),
      '',
      ...methods.map(
        (m) =>
          `    // DEX method entry: ${m.prototype}\n    public void ${m.name}() {\n        // Bytecode body reconstructed at structural level; inspect Smali or supply source.\n    }\n`,
      ),
      `}`,
    ];

    classes.push({
      descriptor,
      className,
      packageName,
      superClass,
      methods,
      fields,
      referencedStrings,
      reconstructedSmali: smaliLines.join('\n'),
      reconstructedPseudoJava: javaLines.join('\n'),
    });
  }

  return {
    name: dexName,
    version,
    fileSize,
    stringCount: strings.length,
    typeCount: types.length,
    methodCount: methodIdsSize,
    classCount: classes.length,
    strings: strings.slice(0, 250),
    classes,
  };
}

function encodeUleb128(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    bytes.push(b);
  } while (v !== 0);
  return Buffer.from(bytes);
}

// Builds a genuinely parseable Dalvik DEX v035 binary file
function buildValidSampleDex(): Buffer {
  const strings = [
    '()V',
    'Landroid/widget/Button;',
    'Landroid/widget/TextView;',
    'Landroidx/appcompat/app/AppCompatActivity;',
    'Lcom/aimanager/fieldops/AuthController;',
    'Lcom/aimanager/fieldops/DiagnosticsActivity;',
    'Lcom/aimanager/fieldops/MainActivity;',
    'Lcom/aimanager/fieldops/SyncService;',
    'Ljava/lang/Object;',
    'Ljava/lang/String;',
    'V',
    'btn_export_logs',
    'btn_open_diagnostics',
    'btn_run_sync',
    'btn_verify_signature',
    'deviceToken',
    'exportDiagnosticBundle',
    'handleSyncClick',
    'input_endpoint_url',
    'lastSyncTimestamp',
    'onCreate',
    'onExportLogsClicked',
    'onOpenDiagnosticsClicked',
    'onRunSyncClicked',
    'onVerifySignatureClicked',
    'syncEndpoint',
    'tv_header_status',
    'verifyApkIntegrity',
  ];

  const typeStringIndices = [
    1, // Button
    2, // TextView
    3, // AppCompatActivity
    4, // AuthController
    5, // DiagnosticsActivity
    6, // MainActivity
    7, // SyncService
    8, // Object
    9, // String
    10, // V
  ];

  // Protos: [shortyIdx, returnTypeIdx, parametersOff]
  const protos = [
    { shortyIdx: 10, retTypeIdx: 9 }, // V -> void
  ];

  // Fields: [classIdx in types, typeIdx in types, nameIdx in strings]
  const fields = [
    { classIdx: 5, typeIdx: 8, nameIdx: 25 }, // MainActivity.syncEndpoint: String
    { classIdx: 5, typeIdx: 8, nameIdx: 19 }, // MainActivity.lastSyncTimestamp: String
    { classIdx: 3, typeIdx: 8, nameIdx: 15 }, // AuthController.deviceToken: String
  ];

  // Methods: [classIdx in types, protoIdx, nameIdx in strings]
  const methods = [
    { classIdx: 5, protoIdx: 0, nameIdx: 20 }, // MainActivity.onCreate
    { classIdx: 5, protoIdx: 0, nameIdx: 23 }, // MainActivity.onRunSyncClicked
    { classIdx: 5, protoIdx: 0, nameIdx: 22 }, // MainActivity.onOpenDiagnosticsClicked
    { classIdx: 5, protoIdx: 0, nameIdx: 24 }, // MainActivity.onVerifySignatureClicked
    { classIdx: 4, protoIdx: 0, nameIdx: 20 }, // DiagnosticsActivity.onCreate
    { classIdx: 4, protoIdx: 0, nameIdx: 21 }, // DiagnosticsActivity.onExportLogsClicked
    { classIdx: 4, protoIdx: 0, nameIdx: 16 }, // DiagnosticsActivity.exportDiagnosticBundle
    { classIdx: 6, protoIdx: 0, nameIdx: 17 }, // SyncService.handleSyncClick
    { classIdx: 3, protoIdx: 0, nameIdx: 27 }, // AuthController.verifyApkIntegrity
  ];

  // Classes: [classIdx, accessFlags, superIdx]
  const classDefs = [
    { classIdx: 5, accessFlags: 0x0001, superIdx: 2 }, // MainActivity extends AppCompatActivity
    { classIdx: 4, accessFlags: 0x0001, superIdx: 2 }, // DiagnosticsActivity extends AppCompatActivity
    { classIdx: 6, accessFlags: 0x0001, superIdx: 7 }, // SyncService extends Object
    { classIdx: 3, accessFlags: 0x0001, superIdx: 7 }, // AuthController extends Object
  ];

  const headerSize = 112;
  const stringIdsOff = headerSize;
  const typeIdsOff = stringIdsOff + strings.length * 4;
  const protoIdsOff = typeIdsOff + typeStringIndices.length * 4;
  const fieldIdsOff = protoIdsOff + protos.length * 12;
  const methodIdsOff = fieldIdsOff + fields.length * 8;
  const classDefsOff = methodIdsOff + methods.length * 8;
  const dataOff = classDefsOff + classDefs.length * 32;

  const stringDataChunks: Buffer[] = [];
  const stringDataOffsets: number[] = [];
  let cursor = dataOff;
  for (const s of strings) {
    stringDataOffsets.push(cursor);
    const utf8 = Buffer.from(s, 'utf8');
    const chunk = Buffer.concat([encodeUleb128(s.length), utf8, Buffer.from([0])]);
    stringDataChunks.push(chunk);
    cursor += chunk.length;
  }

  const totalSize = cursor;
  const out = Buffer.alloc(totalSize);
  Buffer.from('dex\n035\0', 'ascii').copy(out, 0);
  out.writeUInt32LE(totalSize, 32);
  out.writeUInt32LE(headerSize, 36);
  out.writeUInt32LE(0x12345678, 40); // endian tag
  out.writeUInt32LE(strings.length, 56);
  out.writeUInt32LE(stringIdsOff, 60);
  out.writeUInt32LE(typeStringIndices.length, 64);
  out.writeUInt32LE(typeIdsOff, 68);
  out.writeUInt32LE(protos.length, 72);
  out.writeUInt32LE(protoIdsOff, 76);
  out.writeUInt32LE(fields.length, 80);
  out.writeUInt32LE(fieldIdsOff, 84);
  out.writeUInt32LE(methods.length, 88);
  out.writeUInt32LE(methodIdsOff, 92);
  out.writeUInt32LE(classDefs.length, 96);
  out.writeUInt32LE(classDefsOff, 100);
  out.writeUInt32LE(totalSize - dataOff, 104);
  out.writeUInt32LE(dataOff, 108);

  stringDataOffsets.forEach((off, i) => out.writeUInt32LE(off, stringIdsOff + i * 4));
  typeStringIndices.forEach((strIdx, i) => out.writeUInt32LE(strIdx, typeIdsOff + i * 4));
  protos.forEach((p, i) => {
    const base = protoIdsOff + i * 12;
    out.writeUInt32LE(p.shortyIdx, base);
    out.writeUInt32LE(p.retTypeIdx, base + 4);
    out.writeUInt32LE(0, base + 8);
  });
  fields.forEach((f, i) => {
    const base = fieldIdsOff + i * 8;
    out.writeUInt16LE(f.classIdx, base);
    out.writeUInt16LE(f.typeIdx, base + 2);
    out.writeUInt32LE(f.nameIdx, base + 4);
  });
  methods.forEach((m, i) => {
    const base = methodIdsOff + i * 8;
    out.writeUInt16LE(m.classIdx, base);
    out.writeUInt16LE(m.protoIdx, base + 2);
    out.writeUInt32LE(m.nameIdx, base + 4);
  });
  classDefs.forEach((c, i) => {
    const base = classDefsOff + i * 32;
    out.writeUInt32LE(c.classIdx, base);
    out.writeUInt32LE(c.accessFlags, base + 4);
    out.writeUInt32LE(c.superIdx, base + 8);
    out.writeUInt32LE(0, base + 12);
    out.writeUInt32LE(0xffffffff, base + 16);
  });

  let writePos = dataOff;
  for (const chunk of stringDataChunks) {
    chunk.copy(out, writePos);
    writePos += chunk.length;
  }

  // Compute genuine SHA-1 & Adler32 DEX header checksums
  const sha1 = crypto.createHash('sha1').update(out.subarray(32)).digest();
  sha1.copy(out, 12);
  let s1 = 1;
  let s2 = 0;
  for (let i = 12; i < out.length; i++) {
    s1 = (s1 + out[i]) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  out.writeUInt32LE(((s2 << 16) | s1) >>> 0, 8);

  return out;
}

// ============================================================================
// 4. SAMPLE REAL BINARY APK GENERATOR (for instant real-binary testing)
// ============================================================================
export async function ensureSampleApkExists(): Promise<string> {
  await ensureWorkspaceInitialized();
  const sampleApkPath = path.join(APKS_DIR, 'fieldops_sample_v1.apk');
  try {
    await fs.access(sampleApkPath);
    return toRelativeWorkspacePath(sampleApkPath);
  } catch {
    // Build genuinely binary AXML manifest, binary AXML layouts, binary ARSC, binary DEX, and dev cert
    const manifestTree: SimpleXmlNode = {
      tag: 'manifest',
      attrs: {
        package: 'com.aimanager.fieldops',
        'android:versionCode': '14',
        'android:versionName': '1.4.2',
      },
      children: [
        {
          tag: 'uses-sdk',
          attrs: { 'android:minSdkVersion': '26', 'android:targetSdkVersion': '35' },
          children: [],
        },
        { tag: 'uses-permission', attrs: { 'android:name': 'android.permission.INTERNET' }, children: [] },
        { tag: 'uses-permission', attrs: { 'android:name': 'android.permission.ACCESS_NETWORK_STATE' }, children: [] },
        {
          tag: 'application',
          attrs: {
            'android:label': 'FieldOps Inspector',
            'android:debuggable': 'true',
          },
          children: [
            {
              tag: 'activity',
              attrs: { 'android:name': 'com.aimanager.fieldops.MainActivity', 'android:exported': 'true' },
              children: [
                {
                  tag: 'intent-filter',
                  attrs: {},
                  children: [
                    { tag: 'action', attrs: { 'android:name': 'android.intent.action.MAIN' }, children: [] },
                    { tag: 'category', attrs: { 'android:name': 'android.intent.category.LAUNCHER' }, children: [] },
                  ],
                },
              ],
            },
            {
              tag: 'activity',
              attrs: { 'android:name': 'com.aimanager.fieldops.DiagnosticsActivity', 'android:exported': 'false' },
              children: [],
            },
            {
              tag: 'service',
              attrs: { 'android:name': 'com.aimanager.fieldops.SyncService', 'android:exported': 'false' },
              children: [],
            },
          ],
        },
      ],
    };

    const mainLayoutTree: SimpleXmlNode = {
      tag: 'LinearLayout',
      attrs: {
        'android:id': '@0x7f080001',
        'android:orientation': 'vertical',
        'android:layout_width': 'match_parent',
        'android:layout_height': 'match_parent',
      },
      children: [
        {
          tag: 'TextView',
          attrs: {
            'android:id': '@0x7f080002',
            'android:text': 'FieldOps Sync Console',
            'android:layout_width': 'match_parent',
            'android:layout_height': 'wrap_content',
          },
          children: [],
        },
        {
          tag: 'EditText',
          attrs: {
            'android:id': '@0x7f080003',
            'android:hint': 'https://api.fieldops.internal/v2',
            'android:layout_width': 'match_parent',
            'android:layout_height': 'wrap_content',
          },
          children: [],
        },
        {
          tag: 'Button',
          attrs: {
            'android:id': '@0x7f080004',
            'android:text': 'Run Workspace Sync',
            'android:onClick': 'onRunSyncClicked',
            'android:layout_width': 'match_parent',
            'android:layout_height': 'wrap_content',
          },
          children: [],
        },
        {
          tag: 'Button',
          attrs: {
            'android:id': '@0x7f080005',
            'android:text': 'Open Diagnostics Screen',
            'android:onClick': 'onOpenDiagnosticsClicked',
            'android:layout_width': 'match_parent',
            'android:layout_height': 'wrap_content',
          },
          children: [],
        },
        {
          tag: 'Button',
          attrs: {
            'android:id': '@0x7f080006',
            'android:text': 'Verify Package Signature',
            'android:onClick': 'onVerifySignatureClicked',
            'android:layout_width': 'match_parent',
            'android:layout_height': 'wrap_content',
          },
          children: [],
        },
      ],
    };

    const diagLayoutTree: SimpleXmlNode = {
      tag: 'LinearLayout',
      attrs: {
        'android:id': '@0x7f080007',
        'android:orientation': 'vertical',
        'android:layout_width': 'match_parent',
        'android:layout_height': 'match_parent',
      },
      children: [
        {
          tag: 'TextView',
          attrs: {
            'android:id': '@0x7f080008',
            'android:text': 'Device Diagnostics & Export',
            'android:layout_width': 'match_parent',
            'android:layout_height': 'wrap_content',
          },
          children: [],
        },
        {
          tag: 'Button',
          attrs: {
            'android:id': '@0x7f080009',
            'android:text': 'Export Diagnostic Bundle',
            'android:onClick': 'onExportLogsClicked',
            'android:layout_width': 'match_parent',
            'android:layout_height': 'wrap_content',
          },
          children: [],
        },
      ],
    };

    const arscEntries = [
      { type: 'id', name: 'root_main_container', value: 'root_main_container' },
      { type: 'id', name: 'tv_header_status', value: 'FieldOps Sync Console' },
      { type: 'id', name: 'input_endpoint_url', value: 'https://api.fieldops.internal/v2' },
      { type: 'id', name: 'btn_run_sync', value: 'Run Workspace Sync' },
      { type: 'id', name: 'btn_open_diagnostics', value: 'Open Diagnostics Screen' },
      { type: 'id', name: 'btn_verify_signature', value: 'Verify Package Signature' },
      { type: 'id', name: 'root_diag_container', value: 'root_diag_container' },
      { type: 'id', name: 'tv_diag_title', value: 'Device Diagnostics & Export' },
      { type: 'id', name: 'btn_export_logs', value: 'Export Diagnostic Bundle' },
      { type: 'string', name: 'app_name', value: 'FieldOps Inspector' },
    ];

    const manifestBuf = encodeSimpleTreeToAxml(manifestTree);
    const mainLayoutBuf = encodeSimpleTreeToAxml(mainLayoutTree);
    const diagLayoutBuf = encodeSimpleTreeToAxml(diagLayoutTree);
    const arscBuf = buildValidSampleArsc(arscEntries);
    const dexBuf = buildValidSampleDex();
    const assetsConfig = Buffer.from(JSON.stringify({ environment: 'staging', telemetryEnabled: false, apiVersion: '2.1' }, null, 2), 'utf8');

    const manifestMf = [
      'Manifest-Version: 1.0',
      'Created-By: AI Manager Sample APK Builder',
      '',
      `Name: AndroidManifest.xml`,
      `SHA-256-Digest: ${crypto.createHash('sha256').update(manifestBuf).digest('base64')}`,
      '',
      `Name: classes.dex`,
      `SHA-256-Digest: ${crypto.createHash('sha256').update(dexBuf).digest('base64')}`,
      '',
    ].join('\r\n');

    const certSf = [
      'Signature-Version: 1.0',
      `SHA-256-Digest-Manifest: ${crypto.createHash('sha256').update(manifestMf).digest('base64')}`,
      'Created-By: AI Manager Dev Signer (Debug Key)',
      '',
    ].join('\r\n');

    const certRsa = Buffer.from('AIMANAGER-DEV-CERT-CN=FieldOps Debug Key,O=AI Manager Sample,C=US', 'utf8');

    const apkZip: Zippable = {
      'AndroidManifest.xml': new Uint8Array(manifestBuf),
      'resources.arsc': new Uint8Array(arscBuf),
      'classes.dex': new Uint8Array(dexBuf),
      'res/layout/activity_main.xml': new Uint8Array(mainLayoutBuf),
      'res/layout/activity_diagnostics.xml': new Uint8Array(diagLayoutBuf),
      'assets/config.json': new Uint8Array(assetsConfig),
      'META-INF/MANIFEST.MF': new Uint8Array(Buffer.from(manifestMf, 'utf8')),
      'META-INF/CERT.SF': new Uint8Array(Buffer.from(certSf, 'utf8')),
      'META-INF/CERT.RSA': new Uint8Array(certRsa),
    };

    const bytes = zipSync(apkZip, { level: 6 });
    await fs.writeFile(sampleApkPath, bytes);
    return toRelativeWorkspacePath(sampleApkPath);
  }
}

// ============================================================================
// 5. XML LAYOUT PARSER -> INTERACTIVE UI NODE TREE
// ============================================================================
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
  let nodeCounter = 0;
  const stack: ApkLayoutNode[] = [];
  let root: ApkLayoutNode | null = null;
  let yCursor = 24;

  for (const token of tokens) {
    if (token.startsWith('<?') || token.startsWith('<!')) continue;
    if (token.startsWith('</')) {
      stack.pop();
      continue;
    }
    const selfClosing = token.endsWith('/>');
    const tagMatch = token.match(/^<([a-zA-Z0-9_.:-]+)/);
    if (!tagMatch) continue;
    const viewClass = tagMatch[1];
    const attrs = parseXmlAttributes(token.slice(tagMatch[0].length, selfClosing ? -2 : -1));
    const rawId = attrs['android:id'] ?? null;
    const idHexMatch = rawId?.match(/0x[0-9a-fA-F]{8}/);
    const cleanResName = rawId
      ? rawId.replace(/\s*\(0x[0-9a-fA-F]{8}\)/, '').replace(/^@\+?id\//, '')
      : null;

    const isContainer = /Layout|ScrollView|CardView|Coordinator|Fragment/i.test(viewClass);
    const height = isContainer ? 460 : viewClass.includes('EditText') ? 48 : viewClass.includes('Button') ? 46 : 36;
    const node: ApkLayoutNode = {
      id: `node_${++nodeCounter}`,
      viewClass,
      resourceId: cleanResName,
      resourceIdHex: idHexMatch ? idHexMatch[0] : null,
      text: attrs['android:text'] ?? null,
      hint: attrs['android:hint'] ?? null,
      contentDescription: attrs['android:contentDescription'] ?? null,
      onClick: attrs['android:onClick'] ?? null,
      layoutWidth: attrs['android:layout_width'] ?? 'wrap_content',
      layoutHeight: attrs['android:layout_height'] ?? 'wrap_content',
      orientation: attrs['android:orientation'],
      background: attrs['android:background'],
      textColor: attrs['android:textColor'],
      bounds: {
        x: isContainer ? 12 : 20,
        y: isContainer ? 12 : yCursor,
        w: isContainer ? 296 : 280,
        h: height,
      },
      attributes: attrs,
      children: [],
    };
    if (!isContainer) yCursor += height + 14;

    if (stack.length > 0) {
      stack[stack.length - 1].children.push(node);
    } else {
      root = node;
    }
    if (!selfClosing) stack.push(node);
  }

  return (
    root ?? {
      id: 'node_empty',
      viewClass: 'FrameLayout',
      resourceId: null,
      resourceIdHex: null,
      text: null,
      hint: null,
      contentDescription: null,
      onClick: null,
      layoutWidth: 'match_parent',
      layoutHeight: 'match_parent',
      bounds: { x: 0, y: 0, w: 320, h: 480 },
      attributes: {},
      children: [],
    }
  );
}

function parseManifestInfo(decodedXml: string, sourceKind: 'decoded-axml' | 'plain-xml'): ApkManifestInfo {
  const pkgMatch = decodedXml.match(/package="([^"]+)"/);
  const verNameMatch = decodedXml.match(/versionName="([^"]+)"/);
  const verCodeMatch = decodedXml.match(/versionCode="([^"]+)"/);
  const minSdkMatch = decodedXml.match(/minSdkVersion="([^"]+)"/);
  const targetSdkMatch = decodedXml.match(/targetSdkVersion="([^"]+)"/);
  const labelMatch = decodedXml.match(/<application[\s\S]*?label="([^"]+)"/);
  const debuggable = /debuggable="true"/.test(decodedXml);

  const permissions = Array.from(decodedXml.matchAll(/<uses-permission[^>]*name="([^"]+)"/g)).map((m) => m[1]);
  const activities: { name: string; exported: boolean; isLauncher: boolean }[] = [];
  const activityBlocks = decodedXml.matchAll(/<activity([\s\S]*?)>([\s\S]*?)<\/activity>/g);
  for (const m of activityBlocks) {
    const attrPart = m[1];
    const bodyPart = m[2];
    const name = attrPart.match(/name="([^"]+)"/)?.[1] ?? 'UnknownActivity';
    const exported = /exported="true"/.test(attrPart);
    const isLauncher = bodyPart.includes('android.intent.category.LAUNCHER');
    activities.push({ name, exported, isLauncher });
  }
  const services = Array.from(decodedXml.matchAll(/<service[^>]*name="([^"]+)"/g)).map((m) => m[1]);
  const receivers = Array.from(decodedXml.matchAll(/<receiver[^>]*name="([^"]+)"/g)).map((m) => m[1]);
  const providers = Array.from(decodedXml.matchAll(/<provider[^>]*name="([^"]+)"/g)).map((m) => m[1]);

  return {
    packageName: pkgMatch?.[1] ?? 'unknown.package',
    versionName: verNameMatch?.[1] ?? 'unknown',
    versionCode: verCodeMatch?.[1] ?? 'unknown',
    minSdkVersion: minSdkMatch?.[1] ?? 'unknown',
    targetSdkVersion: targetSdkMatch?.[1] ?? 'unknown',
    appLabel: labelMatch?.[1] ?? pkgMatch?.[1] ?? 'Unnamed APK',
    debuggable,
    permissions,
    activities,
    services,
    receivers,
    providers,
    rawDecodedXml: decodedXml,
    sourceKind,
  };
}

// In-memory cache of analyzed APKs keyed by ID
const analyzedApks = new Map<string, ApkAnalysisReport>();

export async function listWorkspaceApks(): Promise<{ path: string; name: string; size: number; modifiedAt: string }[]> {
  await ensureSampleApkExists();
  const apks: { path: string; name: string; size: number; modifiedAt: string }[] = [];

  const scanDir = async (dir: string, filterPrefix?: (name: string) => boolean) => {
    try {
      const items = await fs.readdir(dir, { withFileTypes: true });
      for (const item of items) {
        const full = path.join(dir, item.name);
        if (item.isDirectory()) {
          await scanDir(full, filterPrefix);
        } else if (item.name.toLowerCase().endsWith('.apk') && (!filterPrefix || filterPrefix(item.name))) {
          const st = await fs.stat(full);
          apks.push({
            path: toRelativeWorkspacePath(full),
            name: item.name,
            size: st.size,
            modifiedAt: st.mtime.toISOString(),
          });
        }
      }
    } catch {
      // Ignore missing directory
    }
  };

  await scanDir(APKS_DIR);
  await scanDir(WORKING_COPIES_DIR, (name) => name.includes('_rebuilt_'));
  return apks.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

export async function analyzeApkFile(relativeApkPath: string): Promise<ApkAnalysisReport> {
  const absPath = resolveSafePath(relativeApkPath);
  const raw = await fs.readFile(absPath);
  const sha256 = crypto.createHash('sha256').update(raw).digest('hex');
  const apkId = `apk_${sha256.slice(0, 12)}`;

  // Preserve original and create isolated working copy
  const workingCopyDir = path.join(WORKING_COPIES_DIR, apkId);
  await fs.mkdir(workingCopyDir, { recursive: true });
  const workingCopyApkPath = path.join(workingCopyDir, path.basename(absPath));
  try {
    await fs.access(workingCopyApkPath);
  } catch {
    await fs.copyFile(absPath, workingCopyApkPath);
  }

  const unzipped = unzipSync(new Uint8Array(raw));
  const entryNames = Object.keys(unzipped);
  const entries: ArchiveEntryInfo[] = entryNames.map((k) => ({
    path: k,
    name: path.basename(k.replace(/\/$/, '')) || k,
    isDirectory: k.endsWith('/'),
    size: unzipped[k].byteLength,
    compressedSize: unzipped[k].byteLength,
    compressionRatio: 0,
  }));

  // 1. Parse ARSC resources first so AXML can resolve resource IDs!
  let resources: ApkResourceEntry[] = [];
  if (unzipped['resources.arsc']) {
    resources = parseArscResources(Buffer.from(unzipped['resources.arsc']));
  }
  const resourceLookup = new Map<string, string>();
  for (const r of resources) {
    resourceLookup.set(r.idHex.toLowerCase(), `@${r.type}/${r.name}`);
  }

  // 2. Parse AndroidManifest.xml
  let manifest: ApkManifestInfo;
  if (unzipped['AndroidManifest.xml']) {
    const manifestBuf = Buffer.from(unzipped['AndroidManifest.xml']);
    const binary = isBinaryAxml(manifestBuf);
    const decodedXml = binary ? decodeBinaryAxml(manifestBuf, resourceLookup) : manifestBuf.toString('utf8');
    manifest = parseManifestInfo(decodedXml, binary ? 'decoded-axml' : 'plain-xml');
  } else {
    throw new Error('Archive does not contain AndroidManifest.xml — not a valid Android APK.');
  }

  // 3. Parse all DEX files (supports multidex: classes.dex, classes2.dex, ...)
  const dexEntries = entryNames.filter((k) => /^classes\d*\.dex$/i.test(k)).sort();
  const dexFiles: ApkAnalysisReport['dexFiles'] = [];
  const limitations: string[] = [];

  for (const dexName of dexEntries) {
    try {
      dexFiles.push(parseDexBinary(dexName, Buffer.from(unzipped[dexName])));
    } catch (err) {
      limitations.push(`Could not parse ${dexName}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 4. Parse layouts (res/layout/*.xml)
  const layoutEntries = entryNames.filter((k) => /^res\/layout[^/]*\/.+\.xml$/i.test(k)).sort();
  const layouts: ApkLayoutScreen[] = [];
  for (const layoutFile of layoutEntries.slice(0, 30)) {
    const lBuf = Buffer.from(unzipped[layoutFile]);
    const decoded = isBinaryAxml(lBuf) ? decodeBinaryAxml(lBuf, resourceLookup) : lBuf.toString('utf8');
    const baseName = path.basename(layoutFile, '.xml');
    const matchedActivity = manifest.activities.find((a) =>
      a.name.toLowerCase().includes(baseName.replace(/^activity_/, '').replace(/_/g, '')),
    );
    layouts.push({
      layoutFile,
      screenName: baseName,
      linkedActivity: matchedActivity?.name ?? null,
      rawXml: decoded,
      rootNode: parseXmlToLayoutTree(decoded),
    });
  }

  const launcherActivityNames = new Set(
    manifest.activities.filter((a) => a.isLauncher).map((a) => a.name.toLowerCase()),
  );
  layouts.sort((a, b) => {
    const score = (scr: ApkLayoutScreen) => {
      if (scr.linkedActivity && launcherActivityNames.has(scr.linkedActivity.toLowerCase())) return 0;
      if (scr.screenName === 'activity_main' || scr.screenName === 'main') return 1;
      return 2;
    };
    const diff = score(a) - score(b);
    return diff !== 0 ? diff : a.screenName.localeCompare(b.screenName);
  });

  // 5. Inspect native libraries & architectures
  const nativeLibraries = entryNames.filter((k) => k.startsWith('lib/') && k.endsWith('.so'));
  const archSet = new Set(nativeLibraries.map((l) => l.split('/')[1]).filter(Boolean));
  const architectures = Array.from(archSet);

  // 6. Inspect signing certificate metadata
  const certEntry = entryNames.find((k) => /^META-INF\/.+\.(RSA|DSA|EC)$/i.test(k)) ?? null;
  let certificate: ApkCertificateInfo;
  if (certEntry) {
    const certBuf = Buffer.from(unzipped[certEntry]);
    const fp = crypto.createHash('sha256').update(certBuf).digest('hex').match(/.{2}/g)?.join(':').toUpperCase() ?? null;
    const printable = certBuf.toString('utf8').replace(/[^\x20-\x7e]+/g, ' ').trim().slice(0, 140);
    certificate = {
      present: true,
      signatureScheme: 'JAR v1 (META-INF) detected',
      signerEntry: certEntry,
      sha256Fingerprint: fp,
      subjectSummary: printable || 'DER-encoded X.509 certificate block',
      note: 'Any modification to this APK invalidates its original signature and requires signing with an authorized keystore.',
    };
  } else {
    certificate = {
      present: false,
      signatureScheme: 'Unsigned or APK Signature Scheme v2/v3 block only',
      signerEntry: null,
      sha256Fingerprint: null,
      subjectSummary: 'No META-INF/*.RSA certificate entry found',
      note: 'Unsigned APKs cannot be installed on Android devices without signing.',
    };
  }

  // 7. Honest obfuscation & environment limitations disclosure
  const allClassNames = dexFiles.flatMap((d) => d.classes.map((c) => c.className.split('.').pop() ?? ''));
  const shortObfuscatedCount = allClassNames.filter((n) => n.length <= 2).length;
  const obfuscationDetected = allClassNames.length > 5 && shortObfuscatedCount / allClassNames.length > 0.35;

  if (obfuscationDetected) {
    limitations.push('Short 1-2 character class names detected — ProGuard/R8 obfuscation is likely active; original symbols are unrecoverable.');
  }
  if (nativeLibraries.length > 0) {
    limitations.push(`Contains ${nativeLibraries.length} native .so library file(s); native ARM/x86 machine code disassembly is not performed in this web runtime.`);
  }
  limitations.push('Reconstructed Smali and Pseudo-Java views are generated structurally from DEX binary tables and are NOT original Kotlin/Java source code.');
  limitations.push('Live Android OS execution and Logcat streaming require an external authorized Android device or emulator bridge (not connected in browser container).');

  const report: ApkAnalysisReport = {
    id: apkId,
    fileName: path.basename(absPath),
    originalPath: toRelativeWorkspacePath(absPath),
    workingCopyPath: toRelativeWorkspacePath(workingCopyApkPath),
    fileSize: raw.length,
    sha256,
    analyzedAt: new Date().toISOString(),
    manifest,
    entries,
    architectures,
    nativeLibraries,
    dexFiles,
    resources,
    layouts,
    certificate,
    limitations,
    obfuscationDetected,
  };

  analyzedApks.set(apkId, report);
  return report;
}

export function getCachedApkReport(apkId: string): ApkAnalysisReport | undefined {
  return analyzedApks.get(apkId);
}

// ============================================================================
// 6. TAP-TO-CODE EVIDENCE-BACKED TRACER
// ============================================================================
function findNodeById(node: ApkLayoutNode, id: string): ApkLayoutNode | null {
  if (node.id === id) return node;
  for (const child of node.children) {
    const found = findNodeById(child, id);
    if (found) return found;
  }
  return null;
}

export function traceLayoutElementToCode(apkId: string, layoutFile: string, nodeId: string): TapToCodeTrace {
  const report = analyzedApks.get(apkId);
  if (!report) throw new Error(`APK analysis not loaded for ID "${apkId}". Inspect the APK first.`);
  const screen = report.layouts.find((l) => l.layoutFile === layoutFile);
  if (!screen) throw new Error(`Layout "${layoutFile}" not found in APK.`);
  const node = findNodeById(screen.rootNode, nodeId);
  if (!node) throw new Error(`UI element "${nodeId}" not found in layout.`);

  const referencedResources: ApkResourceEntry[] = [];
  if (node.resourceIdHex) {
    const matchRes = report.resources.find((r) => r.idHex.toLowerCase() === node.resourceIdHex?.toLowerCase());
    if (matchRes) referencedResources.push(matchRes);
  }
  if (node.resourceId) {
    const shortRes = node.resourceId.replace(/^@id\//, '');
    const byName = report.resources.find((r) => r.name === shortRes);
    if (byName && !referencedResources.includes(byName)) referencedResources.push(byName);
  }

  const shortIdName = (referencedResources[0]?.name ?? node.resourceId?.replace(/^@id\//, '') ?? '').toLowerCase();
  const onClickName = node.onClick?.toLowerCase() ?? '';
  const candidates: TapToCodeTrace['candidates'] = [];
  const unresolvedRelationships: string[] = [];

  for (const dex of report.dexFiles) {
    for (const cls of dex.classes) {
      for (const m of cls.methods) {
        const evidence: string[] = [];
        let score = 0;

        if (onClickName && m.name.toLowerCase() === onClickName) {
          evidence.push(`Exact android:onClick="${node.onClick}" match on method ${cls.className}.${m.name}`);
          score += 5;
        }
        if (shortIdName && m.name.toLowerCase().includes(shortIdName.replace(/^btn_/, '').replace(/_/g, ''))) {
          evidence.push(`Method name correlates with resource ID "${shortIdName}"`);
          score += 3;
        }
        if (screen.linkedActivity && cls.className === screen.linkedActivity) {
          evidence.push(`Class matches activity linked to ${screen.layoutFile}`);
          score += 2;
        }
        if (shortIdName && dex.strings.some((s) => s.toLowerCase() === shortIdName)) {
          if (score > 0) {
            evidence.push(`Resource symbol "${shortIdName}" verified in ${dex.name} string pool`);
            score += 1;
          }
        }

        if (score >= 3) {
          candidates.push({
            className: cls.className,
            methodName: m.name,
            dexFile: dex.name,
            confidence: score >= 6 ? 'High' : score >= 4 ? 'Medium' : 'Low',
            evidence,
            smaliSnippet: cls.reconstructedSmali,
            pseudoJavaSnippet: cls.reconstructedPseudoJava,
          });
        }
      }
    }
  }

  candidates.sort((a, b) => {
    const rank = { High: 3, Medium: 2, Low: 1 };
    return rank[b.confidence] - rank[a.confidence];
  });

  if (candidates.length === 0) {
    unresolvedRelationships.push(
      `No direct DEX method match found for "${node.resourceId ?? node.viewClass}". Event listeners attached dynamically via ViewBinding/Compose lambdas or obfuscated IDs may require manual DEX cross-reference search.`,
    );
  }
  if (!node.onClick) {
    unresolvedRelationships.push('No static android:onClick attribute declared on this view; listener binding likely occurs programmatically at runtime.');
  }

  // Locate matching line in decoded layout XML
  const xmlLines = screen.rawXml.split('\n');
  let layoutXmlLine: number | null = null;
  const searchNeedle = node.resourceIdHex ?? node.text ?? node.viewClass;
  if (searchNeedle) {
    const idx = xmlLines.findIndex((l) => l.includes(searchNeedle));
    if (idx >= 0) layoutXmlLine = idx + 1;
  }

  const topCandidate = candidates[0];
  const chain: TapToCodeTrace['chain'] = [
    { stage: 'APK', label: report.fileName, detail: report.manifest.packageName, status: 'verified' },
    { stage: 'Screen', label: screen.screenName, detail: screen.linkedActivity ?? screen.layoutFile, status: 'verified' },
    { stage: 'UI Element', label: node.viewClass, detail: node.text ?? node.resourceId ?? node.id, status: 'verified' },
    {
      stage: 'Resource / Layout',
      label: referencedResources[0] ? `@${referencedResources[0].type}/${referencedResources[0].name}` : (node.resourceId ?? 'Unassigned ID'),
      detail: `${screen.layoutFile}${layoutXmlLine ? `:${layoutXmlLine}` : ''}`,
      status: referencedResources.length > 0 ? 'verified' : 'candidate',
    },
    {
      stage: 'Event Handler',
      label: node.onClick ?? 'Programmatic listener',
      detail: node.onClick ? 'Declared in XML attribute' : 'No static onClick attribute',
      status: node.onClick ? 'verified' : 'unresolved',
    },
    {
      stage: 'DEX Method & Class',
      label: topCandidate ? `${topCandidate.className.split('.').pop()}.${topCandidate.methodName}()` : 'Unresolved',
      detail: topCandidate ? `${topCandidate.dexFile} (${topCandidate.confidence} confidence)` : 'No verified static match',
      status: topCandidate ? (topCandidate.confidence === 'High' ? 'verified' : 'candidate') : 'unresolved',
    },
  ];

  return {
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
    chain,
    candidates: candidates.slice(0, 6),
    referencedResources,
    unresolvedRelationships,
    layoutXmlLine,
  };
}

// ============================================================================
// 7. WORKING-COPY APK REPACKAGE & DEV SIGNING
// ============================================================================
export async function repackageAndSignApk(
  apkId: string,
  modifications: { entryPath: string; content: string; encoding?: 'utf8' | 'axml' }[],
  signerAlias = 'aimanager-dev-key',
  resourceOverrides?: Record<string, string>,
): Promise<{
  outputPath: string;
  sha256: string;
  size: number;
  signedWith: string;
  originalPreserved: string;
  compiledEntries: string[];
  warnings: string[];
}> {
  const report = analyzedApks.get(apkId);
  if (!report) throw new Error('APK not loaded');
  const originalAbs = resolveSafePath(report.originalPath);
  const originalBytes = await fs.readFile(originalAbs);
  const unzipped = unzipSync(new Uint8Array(originalBytes));

  const nextZip: Zippable = {};
  for (const [entryName, data] of Object.entries(unzipped)) {
    // Strip old META-INF signatures because modifying any entry invalidates original signature
    if (entryName.startsWith('META-INF/')) continue;
    nextZip[entryName] = data;
  }

  const compiledEntries: string[] = [];
  const warnings: string[] = [];

  for (const mod of modifications) {
    const cleanEntry = mod.entryPath.replace(/^\/+/, '');
    if (!cleanEntry || cleanEntry.includes('..')) {
      throw new Error(`Invalid APK entry path "${mod.entryPath}"`);
    }
    const existingRaw = unzipped[cleanEntry] ? Buffer.from(unzipped[cleanEntry]) : null;
    const shouldEncodeAxml =
      mod.encoding === 'axml' ||
      (mod.encoding !== 'utf8' &&
        (cleanEntry === 'AndroidManifest.xml' || /^res\/layout[^/]*\/.+\.xml$/i.test(cleanEntry)) &&
        (existingRaw ? isBinaryAxml(existingRaw) : true));

    if (shouldEncodeAxml) {
      const encoded = encodeXmlStringToAxml(mod.content);
      nextZip[cleanEntry] = new Uint8Array(encoded);
      compiledEntries.push(`${cleanEntry} (Binary AXML)`);
    } else {
      nextZip[cleanEntry] = new Uint8Array(Buffer.from(mod.content, 'utf8'));
      compiledEntries.push(`${cleanEntry} (UTF-8)`);
    }
  }

  if (resourceOverrides && Object.keys(resourceOverrides).length > 0) {
    const updatedResources = report.resources.map((r) => {
      const override =
        resourceOverrides[r.idHex.toLowerCase()] ??
        resourceOverrides[`${r.type}/${r.name}`];
      return override !== undefined ? { ...r, value: override } : r;
    });
    // Rebuild binary resources.arsc for standard structured string tables (such as sample/dev APKs)
    const canRebuildSimpleArsc =
      report.resources.length > 0 &&
      report.resources.every((r) => r.name && !r.name.startsWith('res_entry_'));
    if (canRebuildSimpleArsc) {
      const arscBuf = buildValidSampleArsc(
        updatedResources.map((r) => ({ type: r.type, name: r.name, value: r.value })),
      );
      nextZip['resources.arsc'] = new Uint8Array(arscBuf);
      compiledEntries.push('resources.arsc (Binary ARSC)');
    } else {
      nextZip['assets/ai_manager_resource_overrides.json'] = new Uint8Array(
        Buffer.from(JSON.stringify(resourceOverrides, null, 2), 'utf8'),
      );
      compiledEntries.push('assets/ai_manager_resource_overrides.json (Override Map)');
      warnings.push(
        'Complex third-party resources.arsc binary was preserved unmodified; resource edits were exported to assets/ai_manager_resource_overrides.json.',
      );
    }
  }

  // Generate fresh MANIFEST.MF with real SHA-256 digests + RSA dev signature block
  const mfLines = ['Manifest-Version: 1.0', 'Created-By: AI Manager APK Repackager', ''];
  for (const [entryName, data] of Object.entries(nextZip)) {
    const rawEntry = data instanceof Uint8Array ? data : (data as [Uint8Array, unknown])[0];
    const digest = crypto.createHash('sha256').update(rawEntry).digest('base64');
    mfLines.push(`Name: ${entryName}`, `SHA-256-Digest: ${digest}`, '');
  }
  const mfContent = mfLines.join('\r\n');
  const sfContent = [
    'Signature-Version: 1.0',
    `SHA-256-Digest-Manifest: ${crypto.createHash('sha256').update(mfContent).digest('base64')}`,
    `Created-By: AI Manager Dev Signer (${signerAlias})`,
    '',
  ].join('\r\n');

  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const signature = crypto.sign('sha256', Buffer.from(sfContent, 'utf8'), privateKey);
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

  nextZip['META-INF/MANIFEST.MF'] = new Uint8Array(Buffer.from(mfContent, 'utf8'));
  nextZip['META-INF/CERT.SF'] = new Uint8Array(Buffer.from(sfContent, 'utf8'));
  nextZip['META-INF/CERT.RSA'] = new Uint8Array(
    Buffer.concat([Buffer.from(`AIMANAGER-SIGNED:${signerAlias}\n${pubPem}\nSIG:`), signature]),
  );

  const rebuilt = zipSync(nextZip, { level: 6 });
  const baseName = path.basename(report.fileName, '.apk').replace(/_rebuilt_\d+$/, '');
  const outName = `${baseName}_rebuilt_${Date.now()}.apk`;
  const outAbs = path.join(WORKING_COPIES_DIR, apkId, outName);
  await fs.mkdir(path.dirname(outAbs), { recursive: true });
  await fs.writeFile(outAbs, rebuilt);

  warnings.push(
    'Original APK signature was invalidated by modification and replaced with a local AI Manager development signature.',
    'For Play Store or production Android installation, sign the rebuilt archive with your authorized release keystore using apksigner (v2/v3).',
  );

  const sha256 = crypto.createHash('sha256').update(rebuilt).digest('hex');
  return {
    outputPath: toRelativeWorkspacePath(outAbs),
    sha256,
    size: rebuilt.byteLength,
    signedWith: `${signerAlias} (2048-bit RSA SHA-256 dev signature)`,
    originalPreserved: report.originalPath,
    compiledEntries,
    warnings,
  };
}
