import type { ApkAnalysisReport } from '../types/workstation';

export const MAX_CLOUD_FILE_TEXT_CHARS = 120_000;
export const MAX_CLOUD_APK_SUMMARY_CHARS = 175_000;

export interface CloudWorkspaceFileRecord {
  id: string;
  path: string;
  name: string;
  isDirectory: boolean;
  isBinary: boolean;
  size: number;
  content: string;
  encoding: 'utf8' | 'base64' | 'metadata-only';
  updatedAt: string;
}

export interface CompactApkAiSnapshot {
  id: string;
  fileName: string;
  originalPath: string;
  fileSize: number;
  sha256: string;
  analyzedAt: string;
  manifest: ApkAnalysisReport['manifest'];
  architectures: string[];
  nativeLibraries: string[];
  certificate: ApkAnalysisReport['certificate'];
  obfuscationDetected: boolean;
  limitations: string[];
  entries: { path: string; size: number; isDirectory: boolean }[];
  resources: ApkAnalysisReport['resources'];
  layouts: {
    layoutFile: string;
    screenName: string;
    linkedActivity: string | null;
    rawXml: string;
  }[];
  dexFiles: {
    name: string;
    version: string;
    fileSize: number;
    stringCount: number;
    typeCount: number;
    methodCount: number;
    classCount: number;
    strings: string[];
    classes: {
      descriptor: string;
      className: string;
      packageName: string;
      superClass: string;
      methods: { name: string; prototype: string; accessFlags: string }[];
      fields: { name: string; type: string }[];
      referencedStrings: string[];
      reconstructedSmali: string;
      reconstructedPseudoJava: string;
    }[];
  }[];
}

export interface CloudApkRecord {
  id: string;
  path: string;
  fileName: string;
  packageName: string;
  versionName: string;
  versionCode: string;
  appLabel: string;
  fileSize: number;
  sha256: string;
  summary: CompactApkAiSnapshot | null;
  updatedAt: string;
}

/**
 * Deterministic, Firestore-safe document ID for any workspace path
 * matching `^[a-zA-Z0-9_-]{1,128}$`.
 */
export function pathToFirestoreDocId(relPath: string, prefix = 'f'): string {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (ch + i) & 0xffff;
    h2 = Math.imul(h2, 0x01000193);
  }
  const hash = (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  const slug = normalized
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '') || 'doc';
  return `${safePrefix}_${slug || 'item'}_${hash}`.slice(0, 120);
}

/**
 * Builds a bounded, schema-compliant payload for `/users/{uid}/workspaceFiles/{fileId}`.
 */
export function buildCloudWorkspaceFilePayload(
  uid: string,
  input: {
    path: string;
    isDirectory?: boolean;
    isBinary?: boolean;
    size?: number;
    content?: string;
    encoding?: 'utf8' | 'base64' | 'metadata-only';
  },
) {
  const cleanPath = input.path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').slice(0, 300);
  const name = (cleanPath.split('/').pop() || 'file').slice(0, 160);
  const isDirectory = Boolean(input.isDirectory);
  const isBinary = !isDirectory && Boolean(input.isBinary);
  const rawContent = isDirectory ? '' : (input.content ?? '');

  let encoding: 'utf8' | 'base64' | 'metadata-only' = input.encoding ?? (isBinary ? 'metadata-only' : 'utf8');
  let content = rawContent;

  if (isDirectory) {
    encoding = 'metadata-only';
    content = '';
  } else if (content.length > MAX_CLOUD_FILE_TEXT_CHARS) {
    // Do not corrupt binary or code with mid-file truncation in cloud storage; store metadata-only when >120KB
    if (isBinary || encoding === 'base64') {
      encoding = 'metadata-only';
      content = '';
    } else {
      content = content.slice(0, MAX_CLOUD_FILE_TEXT_CHARS);
    }
  }

  const size = Math.max(0, Math.min(2_147_483_648, Math.round(input.size ?? content.length)));

  return {
    ownerId: uid,
    path: cleanPath,
    name,
    isDirectory,
    isBinary,
    size,
    content,
    encoding,
  };
}

/**
 * Compacts a full ApkAnalysisReport into a rich yet size-bounded reverse-engineering
 * snapshot suitable for both Firestore persistence and Gemini AI context injection.
 */
export function buildCompactApkSnapshot(
  report: ApkAnalysisReport,
  maxBytes = MAX_CLOUD_APK_SUMMARY_CHARS,
): CompactApkAiSnapshot {
  const base: CompactApkAiSnapshot = {
    id: report.id,
    fileName: report.fileName,
    originalPath: report.originalPath,
    fileSize: report.fileSize,
    sha256: report.sha256,
    analyzedAt: report.analyzedAt,
    manifest: {
      ...report.manifest,
      rawDecodedXml: report.manifest.rawDecodedXml.slice(0, 24_000),
      permissions: report.manifest.permissions.slice(0, 120),
      activities: report.manifest.activities.slice(0, 80),
      services: report.manifest.services.slice(0, 60),
      receivers: report.manifest.receivers.slice(0, 60),
      providers: report.manifest.providers.slice(0, 40),
    },
    architectures: report.architectures.slice(0, 16),
    nativeLibraries: report.nativeLibraries.slice(0, 80),
    certificate: report.certificate,
    obfuscationDetected: report.obfuscationDetected,
    limitations: report.limitations.slice(0, 10),
    entries: report.entries.slice(0, 350).map((e) => ({
      path: e.path,
      size: e.size,
      isDirectory: e.isDirectory,
    })),
    resources: report.resources.slice(0, 120),
    layouts: report.layouts.slice(0, 12).map((l) => ({
      layoutFile: l.layoutFile,
      screenName: l.screenName,
      linkedActivity: l.linkedActivity,
      rawXml: l.rawXml.slice(0, 4_000),
    })),
    dexFiles: report.dexFiles.slice(0, 6).map((d) => ({
      name: d.name,
      version: d.version,
      fileSize: d.fileSize,
      stringCount: d.stringCount,
      typeCount: d.typeCount,
      methodCount: d.methodCount,
      classCount: d.classCount,
      strings: d.strings.slice(0, 180),
      classes: d.classes.slice(0, 60).map((c) => ({
        descriptor: c.descriptor,
        className: c.className,
        packageName: c.packageName,
        superClass: c.superClass,
        methods: c.methods.slice(0, 25),
        fields: c.fields.slice(0, 20),
        referencedStrings: c.referencedStrings.slice(0, 25),
        reconstructedSmali: c.reconstructedSmali.slice(0, 1_500),
        reconstructedPseudoJava: c.reconstructedPseudoJava.slice(0, 1_500),
      })),
    })),
  };

  // Progressive trimming if serialized JSON exceeds maxBytes
  if (JSON.stringify(base).length <= maxBytes) {
    return base;
  }

  for (const dex of base.dexFiles) {
    dex.classes = dex.classes.slice(0, 35).map((c) => ({
      ...c,
      reconstructedSmali: c.reconstructedSmali.slice(0, 600),
      reconstructedPseudoJava: c.reconstructedPseudoJava.slice(0, 600),
      referencedStrings: c.referencedStrings.slice(0, 12),
    }));
    dex.strings = dex.strings.slice(0, 100);
  }
  base.layouts = base.layouts.slice(0, 8).map((l) => ({ ...l, rawXml: l.rawXml.slice(0, 2_000) }));
  base.entries = base.entries.slice(0, 200);
  base.resources = base.resources.slice(0, 60);

  if (JSON.stringify(base).length <= maxBytes) {
    return base;
  }

  // Final tight trim
  base.manifest.rawDecodedXml = base.manifest.rawDecodedXml.slice(0, 8_000);
  base.layouts = base.layouts.slice(0, 5).map((l) => ({ ...l, rawXml: l.rawXml.slice(0, 1_000) }));
  for (const dex of base.dexFiles) {
    dex.classes = dex.classes.slice(0, 20).map((c) => ({
      ...c,
      reconstructedSmali: c.reconstructedSmali.slice(0, 300),
      reconstructedPseudoJava: c.reconstructedPseudoJava.slice(0, 300),
      methods: c.methods.slice(0, 12),
      fields: c.fields.slice(0, 8),
    }));
  }
  return base;
}

export function buildCloudApkRecordPayload(uid: string, report: ApkAnalysisReport) {
  const snapshot = buildCompactApkSnapshot(report, MAX_CLOUD_APK_SUMMARY_CHARS);
  let summaryJson = JSON.stringify(snapshot);
  if (summaryJson.length > 180_000) {
    summaryJson = JSON.stringify({
      id: report.id,
      fileName: report.fileName,
      originalPath: report.originalPath,
      fileSize: report.fileSize,
      sha256: report.sha256,
      analyzedAt: report.analyzedAt,
      manifest: {
        ...report.manifest,
        rawDecodedXml: report.manifest.rawDecodedXml.slice(0, 4_000),
      },
      architectures: report.architectures.slice(0, 10),
      nativeLibraries: report.nativeLibraries.slice(0, 30),
      certificate: report.certificate,
      obfuscationDetected: report.obfuscationDetected,
      limitations: report.limitations.slice(0, 5),
      entries: [],
      resources: [],
      layouts: [],
      dexFiles: [],
    }).slice(0, 180_000);
  }

  return {
    ownerId: uid,
    path: report.originalPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').slice(0, 300),
    fileName: report.fileName.slice(0, 180),
    packageName: (report.manifest.packageName || '').slice(0, 200),
    versionName: (report.manifest.versionName || '').slice(0, 64),
    versionCode: (report.manifest.versionCode || '').slice(0, 32),
    appLabel: (report.manifest.appLabel || '').slice(0, 160),
    fileSize: Math.max(0, Math.min(2_147_483_648, Math.round(report.fileSize || 0))),
    sha256: (report.sha256 || '').slice(0, 128),
    summaryJson,
  };
}
