export type DestinationId =
  | 'home'
  | 'files'
  | 'code'
  | 'ai'
  | 'lab'
  | 'apk-workshop'
  | 'apk-explorer'
  | 'build'
  | 'archive'
  | 'network'
  | 'drive'
  | 'git'
  | 'gmail'
  | 'terminal'
  | 'plugins'
  | 'settings';

export interface FileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  modifiedAt: string;
  extension: string;
  permissions: string;
  isHidden: boolean;
  isSymlink: boolean;
  mimeCategory: 'code' | 'text' | 'archive' | 'apk' | 'image' | 'binary' | 'folder';
}

export interface FileProperties extends FileEntry {
  sha256: string;
  md5: string;
  createdAt: string;
  lineCount?: number;
  encoding: string;
  isBinary: boolean;
}

export interface RecycleBinEntry {
  id: string;
  name: string;
  originalPath: string;
  deletedAt: string;
  size: number;
  isDirectory: boolean;
}

export interface StorageBreakdown {
  totalBytes: number;
  fileCount: number;
  folderCount: number;
  categories: {
    label: string;
    bytes: number;
    count: number;
  }[];
  largestFiles: { path: string; size: number }[];
}

export interface ArchiveEntryInfo {
  path: string;
  name: string;
  isDirectory: boolean;
  size: number;
  compressedSize: number;
  compressionRatio: number;
}

export interface ArchiveInspection {
  archivePath: string;
  format: string;
  entryCount: number;
  totalUncompressedBytes: number;
  totalCompressedBytes: number;
  integrityValid: boolean;
  securityChecks: {
    pathTraversalBlocked: number;
    bombRisk: boolean;
    notes: string[];
  };
  entries: ArchiveEntryInfo[];
}

export type LanguageCategory =
  | 'Web Development'
  | 'Android Development'
  | 'Systems Programming'
  | 'Scripting'
  | 'Database'
  | 'Game Development'
  | 'AI & Data Science'
  | 'Enterprise & Functional'
  | 'Config & Documentation';

export interface LanguageCapability {
  id: string;
  name: string;
  category: LanguageCategory;
  extensions: string[];
  prismGrammar: string;
  viewable: boolean;
  editable: boolean;
  syntaxHighlighting: boolean;
  formatting: boolean;
  analysis: boolean;
  autocomplete: boolean;
  executable: boolean;
  compilable: boolean;
  debuggable: boolean;
  livePreview: boolean;
  runtimeNote: string;
}

export interface DetectedRuntime {
  id: string;
  name: string;
  available: boolean;
  version: string | null;
  command: string;
  languages: string[];
  sandboxed: boolean;
  availabilityNote?: string;
}

export interface ExecutionResult {
  id: string;
  language: string;
  runtime: string;
  filePath: string | null;
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
  timestamp: string;
}

export interface ApkManifestInfo {
  packageName: string;
  versionName: string;
  versionCode: string;
  minSdkVersion: string;
  targetSdkVersion: string;
  appLabel: string;
  debuggable: boolean;
  permissions: string[];
  activities: { name: string; exported: boolean; isLauncher: boolean }[];
  services: string[];
  receivers: string[];
  providers: string[];
  rawDecodedXml: string;
  sourceKind: 'decoded-axml' | 'plain-xml';
}

export interface ApkResourceEntry {
  idHex: string;
  type: string;
  name: string;
  value: string;
  qualifier: string;
}

export interface ApkDexClassInfo {
  descriptor: string;
  className: string;
  packageName: string;
  superClass: string;
  methods: { name: string; prototype: string; accessFlags: string }[];
  fields: { name: string; type: string }[];
  referencedStrings: string[];
  reconstructedSmali: string;
  reconstructedPseudoJava: string;
}

export interface ApkLayoutNode {
  id: string;
  viewClass: string;
  resourceId: string | null;
  resourceIdHex: string | null;
  text: string | null;
  hint: string | null;
  contentDescription: string | null;
  onClick: string | null;
  layoutWidth: string;
  layoutHeight: string;
  orientation?: string;
  background?: string;
  textColor?: string;
  bounds: { x: number; y: number; w: number; h: number };
  attributes: Record<string, string>;
  children: ApkLayoutNode[];
}

export interface ApkLayoutScreen {
  layoutFile: string;
  screenName: string;
  linkedActivity: string | null;
  rawXml: string;
  rootNode: ApkLayoutNode;
}

export interface ApkCertificateInfo {
  present: boolean;
  signatureScheme: string;
  signerEntry: string | null;
  sha256Fingerprint: string | null;
  subjectSummary: string;
  note: string;
}

export interface ApkAnalysisReport {
  id: string;
  fileName: string;
  originalPath: string;
  workingCopyPath: string;
  fileSize: number;
  sha256: string;
  analyzedAt: string;
  manifest: ApkManifestInfo;
  entries: ArchiveEntryInfo[];
  architectures: string[];
  nativeLibraries: string[];
  dexFiles: {
    name: string;
    version: string;
    fileSize: number;
    stringCount: number;
    typeCount: number;
    methodCount: number;
    classCount: number;
    strings: string[];
    classes: ApkDexClassInfo[];
  }[];
  resources: ApkResourceEntry[];
  layouts: ApkLayoutScreen[];
  certificate: ApkCertificateInfo;
  limitations: string[];
  obfuscationDetected: boolean;
}

export interface TapToCodeTrace {
  apkId: string;
  screenName: string;
  layoutFile: string;
  selectedElement: {
    id: string;
    viewClass: string;
    resourceId: string | null;
    resourceIdHex: string | null;
    text: string | null;
    onClick: string | null;
  };
  chain: {
    stage: string;
    label: string;
    detail: string;
    status: 'verified' | 'candidate' | 'unresolved';
  }[];
  candidates: {
    className: string;
    methodName: string;
    dexFile: string;
    confidence: 'High' | 'Medium' | 'Low';
    evidence: string[];
    smaliSnippet: string;
    pseudoJavaSnippet: string;
  }[];
  referencedResources: ApkResourceEntry[];
  unresolvedRelationships: string[];
  layoutXmlLine: number | null;
}

export interface StagedPatch {
  id: string;
  filePath: string;
  title: string;
  explanation: string;
  originalContent: string;
  modifiedContent: string;
  unifiedDiff: string;
  addedLines: number;
  removedLines: number;
  baseSha256: string;
  conflictDetected?: boolean;
  status: 'pending' | 'applied' | 'rejected' | 'reverted';
  createdAt: string;
  source: 'gemini-agent' | 'apk-studio' | 'manual';
}

export interface ProjectIndexMap {
  projectPath: string;
  indexedAt: string;
  totalFiles: number;
  totalFolders: number;
  languages: { language: string; count: number }[];
  entryPoints: string[];
  configFiles: string[];
  apkFiles: string[];
  sampleTree: string[];
}

export interface CheckpointRecord {
  id: string;
  label: string;
  description: string;
  createdAt: string;
  files: string[];
  projectRoot: string;
  totalBytes: number;
}

export interface AuditFinding {
  id: string;
  severity: 'Critical' | 'High' | 'Medium' | 'Low';
  category: string;
  filePath: string;
  line: number | null;
  title: string;
  evidence: string;
  rootCause: string;
  recommendedFix: string;
}

export interface ProjectAuditReport {
  id: string;
  targetPath: string;
  createdAt: string;
  modelUsed: string;
  summary: string;
  findings: AuditFinding[];
  filesScanned: number;
}

export interface GeminiModelStatus {
  requestedModel: string;
  activeModel: string;
  available: boolean;
  checkedAt: string;
  error: string | null;
  apiKeyConfigured: boolean;
  supportedAlternatives: { id: string; label: string; note: string }[];
}

export type AgentClientAction =
  | { type: 'navigate'; destination: DestinationId; label: string }
  | { type: 'open_apk'; apkPath: string; mode: 'workshop' | 'explorer'; label: string }
  | { type: 'open_file'; filePath: string; mode?: 'editor' | 'preview' | 'hex'; label: string }
  | { type: 'set_theme'; theme: 'dark' | 'light' | 'system'; label: string }
  | { type: 'refresh_workspace'; label: string };

export interface AgentToolCallLog {
  id: string;
  toolName: string;
  args: Record<string, unknown>;
  status: 'ok' | 'error';
  summary: string;
  durationMs: number;
}

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  model?: string;
  toolCalls?: AgentToolCallLog[];
  stagedPatchIds?: string[];
  workflowStages?: string[];
  clientActions?: AgentClientAction[];
  error?: string;
}

export interface UserBookmark {
  id: string;
  label: string;
  path: string;
  kind: 'folder' | 'file' | 'apk';
  createdAt: string;
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  permissions: string[];
  enabled: boolean;
  builtIn: boolean;
  apiVersion: string;
}

export interface GitHubUserProfile {
  login: string;
  name: string | null;
  avatarUrl: string;
  htmlUrl: string;
  publicRepos: number;
  privateRepos: number;
}

export interface GitHubRepoSummary {
  fullName: string;
  name: string;
  owner: string;
  description: string | null;
  private: boolean;
  htmlUrl: string;
  defaultBranch: string;
  language: string | null;
  stars: number;
  forks: number;
  updatedAt: string;
  topics: string[];
}

export interface GitHubRepoContentItem {
  name: string;
  path: string;
  type: 'file' | 'dir' | 'symlink' | 'submodule';
  size: number;
  htmlUrl: string | null;
}

export interface GitHubStatusResponse {
  connected: boolean;
  configured: boolean;
  redirectUri: string;
  user: GitHubUserProfile | null;
}
