import crypto from 'node:crypto';
import path from 'node:path';
import { createTwoFilesPatch } from 'diff';
import { GoogleGenAI, Type, type FunctionDeclaration } from '@google/genai';
import {
  createCheckpoint,
  listCheckpoints,
  listDirectory,
  readTextFile,
  searchWorkspace,
  writeTextFile,
} from './workspaceFs.ts';
import {
  detectHostRuntimes,
  executeWorkspaceFile,
  inspectProjectBuildCapabilities,
  runConfinedTerminalCommand,
} from './executionEngine.ts';
import {
  analyzeApkFile,
  listWorkspaceApks,
  readApkEntryContent,
  traceLayoutElementToCodeAsync,
} from './apkEngine.ts';
import {
  importGitHubRepoToWorkspace,
  inspectGitHubRepo,
  listUserGitHubRepos,
  readGitHubRepoFile,
  searchPublicGitHubRepos,
} from './githubService.ts';
import type {
  AgentClientAction,
  AgentToolCallLog,
  AuditFinding,
  DestinationId,
  ExecutionResult,
  GeminiModelStatus,
  ProjectAuditReport,
  ProjectIndexMap,
  StagedPatch,
} from '../../src/types/workstation';
import type { CompactApkAiSnapshot } from '../../src/utils/cloudSyncHelpers.ts';

export interface ToolRecallEntry {
  toolName: string;
  args: Record<string, unknown>;
  summary: string;
  status: 'ok' | 'error';
  timestamp: string;
}

export interface AgentActiveContext {
  activeFile?: string;
  activeProject?: string;
  activeApk?: string;
  availableApks?: string[];
  apkSnapshots?: CompactApkAiSnapshot[];
  currentDestination?: DestinationId;
  themePreference?: 'dark' | 'light' | 'system';
  recentToolHistory?: ToolRecallEntry[];
  /** Strictly populated server-side from HttpOnly OAuth session cookie — never from client input. */
  githubAccessToken?: string | null;
  githubConnectedLogin?: string | null;
}

const VALID_DESTINATIONS = new Set<DestinationId>([
  'home',
  'files',
  'code',
  'ai',
  'lab',
  'apk-workshop',
  'apk-explorer',
  'build',
  'archive',
  'network',
  'drive',
  'git',
  'gmail',
  'terminal',
  'plugins',
  'settings',
]);

const serverToolRecallMemory: ToolRecallEntry[] = [];

function recordToolRecall(entry: ToolRecallEntry): void {
  serverToolRecallMemory.push(entry);
  if (serverToolRecallMemory.length > 80) {
    serverToolRecallMemory.splice(0, serverToolRecallMemory.length - 80);
  }
}

export const REQUESTED_DEFAULT_MODEL = 'gemini-3.5-flash-lite';

export const SUPPORTED_MODEL_OPTIONS = [
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    note: 'Default low-latency coding, inspection, and tool-calling model.',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen (Flash)',
    note: 'High-speed multi-step autonomous coding, auditing, and self-repair.',
  },
];

let selectedModel = REQUESTED_DEFAULT_MODEL;
const stagedPatches = new Map<string, StagedPatch>();
const auditReports: ProjectAuditReport[] = [];
const projectIndexCache = new Map<string, ProjectIndexMap>();

function sha256Text(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function createGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Add your Gemini API key in Settings > Secrets to enable AI features.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function getSelectedModel(): string {
  return selectedModel;
}

export function setSelectedModel(modelId: string): string {
  const allowed = SUPPORTED_MODEL_OPTIONS.find((m) => m.id === modelId);
  if (!allowed) {
    throw new Error(`Unsupported model selection "${modelId}". Select an explicitly verified model.`);
  }
  selectedModel = allowed.id;
  return selectedModel;
}

export function formatGeminiApiError(err: unknown, modelId: string): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  if (/API_KEY_INVALID|PERMISSION_DENIED|403|401/i.test(raw)) {
    return 'Server GEMINI_API_KEY was rejected (API_KEY_INVALID / PERMISSION_DENIED). Verify the key in AI Studio Settings > Secrets or your server environment.';
  }
  if (/RESOURCE_EXHAUSTED|429/i.test(raw)) {
    return `Gemini API quota reached (429 RESOURCE_EXHAUSTED) for "${modelId}". Check billing or quota in AI Studio Settings > Secrets.`;
  }
  if (/NOT_FOUND|404/i.test(raw)) {
    return `Model "${modelId}" was not found (404). Switch to another verified model such as gemini-4-hydrogen or gemini-3.5-flash-lite.`;
  }
  return `Model "${modelId}" returned an API error and was NOT silently replaced: ${raw}`;
}

async function generateWithTransientRetry<T>(operation: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err ?? '');
      const isTransient = /\b(500|502|503|504|UNAVAILABLE|DEADLINE_EXCEEDED)\b/i.test(msg);
      if (!isTransient || attempt === maxRetries) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 400 * Math.pow(2, attempt)));
    }
  }
  throw lastError;
}

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  '.ts': 'TypeScript',
  '.tsx': 'TypeScript',
  '.js': 'JavaScript',
  '.jsx': 'JavaScript',
  '.mjs': 'JavaScript',
  '.kt': 'Kotlin',
  '.kts': 'Kotlin',
  '.java': 'Java',
  '.py': 'Python',
  '.c': 'C',
  '.h': 'C/C++ Header',
  '.cpp': 'C++',
  '.cc': 'C++',
  '.html': 'HTML',
  '.css': 'CSS',
  '.scss': 'SCSS',
  '.xml': 'XML',
  '.json': 'JSON',
  '.sql': 'SQL',
  '.sh': 'Shell',
  '.dart': 'Dart',
  '.php': 'PHP',
  '.cs': 'C#',
  '.smali': 'Smali',
  '.md': 'Markdown',
  '.gradle': 'Gradle',
};

const ENTRY_POINT_PATTERNS = [
  /^index\.(html|ts|tsx|js|jsx)$/i,
  /^main\.(ts|tsx|js|py|kt|java|c|cpp|dart)$/i,
  /^app\.(ts|tsx|js|py)$/i,
  /^MainActivity\.(kt|java)$/i,
  /^server\.(ts|js)$/i,
  /^benchmark\.(js|ts|py)$/i,
  /^analyze\.py$/i,
];

const CONFIG_FILE_NAMES = new Set([
  'package.json',
  'tsconfig.json',
  'vite.config.ts',
  'build.gradle',
  'settings.gradle',
  'androidmanifest.xml',
  'capacitor.config.json',
  'pyproject.toml',
  'requirements.txt',
  'cargo.toml',
  'pubspec.yaml',
  'cmakelists.txt',
  'makefile',
]);

/**
 * Section 3: Project Understanding — builds and caches a real workspace project map
 * identifying folder structure, languages, entry points, config files, and APKs.
 */
export async function buildProjectIndex(projectPath = 'projects', forceRefresh = false): Promise<ProjectIndexMap> {
  const normalizedKey = projectPath.trim() || 'projects';
  const cached = projectIndexCache.get(normalizedKey);
  if (cached && !forceRefresh) {
    return cached;
  }

  let totalFiles = 0;
  let totalFolders = 0;
  const languageCounts = new Map<string, number>();
  const entryPoints: string[] = [];
  const configFiles: string[] = [];
  const apkFiles: string[] = [];
  const sampleTree: string[] = [];

  async function walk(relPath: string, depth: number) {
    if (depth > 4 || totalFiles > 250) return;
    const dir = await listDirectory(relPath);
    for (const entry of dir.entries) {
      if (sampleTree.length < 80) {
        sampleTree.push(entry.isDirectory ? `${entry.path}/` : entry.path);
      }
      if (entry.isDirectory) {
        totalFolders += 1;
        await walk(entry.path, depth + 1);
      } else {
        totalFiles += 1;
        const ext = path.posix.extname(entry.name).toLowerCase();
        const lang = EXTENSION_LANGUAGE_MAP[ext];
        if (lang) {
          languageCounts.set(lang, (languageCounts.get(lang) ?? 0) + 1);
        }
        if (ext === '.apk') {
          apkFiles.push(entry.path);
        }
        if (ENTRY_POINT_PATTERNS.some((re) => re.test(entry.name))) {
          entryPoints.push(entry.path);
        }
        if (CONFIG_FILE_NAMES.has(entry.name.toLowerCase())) {
          configFiles.push(entry.path);
        }
      }
    }
  }

  await walk(normalizedKey, 0);

  // Also include workspace/apks so the agent always sees uploaded APKs in the project index
  if (normalizedKey === 'projects' || normalizedKey === '') {
    try {
      const workspaceApks = await listWorkspaceApks();
      for (const a of workspaceApks) {
        if (!apkFiles.includes(a.path)) apkFiles.push(a.path);
      }
    } catch {
      // ignore
    }
  }

  const map: ProjectIndexMap = {
    projectPath: normalizedKey,
    indexedAt: new Date().toISOString(),
    totalFiles,
    totalFolders,
    languages: Array.from(languageCounts.entries())
      .map(([language, count]) => ({ language, count }))
      .sort((a, b) => b.count - a.count),
    entryPoints: entryPoints.slice(0, 20),
    configFiles: configFiles.slice(0, 20),
    apkFiles: apkFiles.slice(0, 15),
    sampleTree,
  };

  projectIndexCache.set(normalizedKey, map);
  return map;
}

export function invalidateProjectIndexCache(): void {
  projectIndexCache.clear();
}

const MODEL_STATUS_CACHE_OK_MS = 120_000;
const MODEL_STATUS_CACHE_ERR_MS = 20_000;
const MODEL_VERIFY_TIMEOUT_MS = 8_000;

const modelStatusCache = new Map<string, { status: GeminiModelStatus; expiresAt: number }>();
const inFlightModelChecks = new Map<string, Promise<GeminiModelStatus>>();

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s.`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Verifies exact model availability directly against the Gemini API.
 * Uses fast metadata lookup (`models.get`) with a strict 8s timeout and short-lived cache
 * so UI verification completes in ~150ms instead of hanging. Never silently replaces the model.
 */
export async function checkModelAvailability(
  modelToCheck = selectedModel,
  forceRefresh = false,
): Promise<GeminiModelStatus> {
  const apiKeyConfigured = Boolean(process.env.GEMINI_API_KEY);
  const now = Date.now();

  if (!apiKeyConfigured) {
    return {
      requestedModel: REQUESTED_DEFAULT_MODEL,
      activeModel: modelToCheck,
      available: false,
      checkedAt: new Date(now).toISOString(),
      error: 'GEMINI_API_KEY is not set in the server environment. Configure it in AI Studio Settings > Secrets (or your deployed server env).',
      apiKeyConfigured: false,
      supportedAlternatives: SUPPORTED_MODEL_OPTIONS,
    };
  }

  if (!forceRefresh) {
    const cached = modelStatusCache.get(modelToCheck);
    if (cached && cached.expiresAt > now) {
      return cached.status;
    }
    const pending = inFlightModelChecks.get(modelToCheck);
    if (pending) {
      return pending;
    }
  }

  const runProbe = (async (): Promise<GeminiModelStatus> => {
    const checkedAt = new Date().toISOString();
    try {
      const ai = createGeminiClient();
      await withTimeout(
        ai.models.get({ model: modelToCheck }),
        MODEL_VERIFY_TIMEOUT_MS,
        `Gemini API verification for "${modelToCheck}"`,
      );
      const status: GeminiModelStatus = {
        requestedModel: REQUESTED_DEFAULT_MODEL,
        activeModel: modelToCheck,
        available: true,
        checkedAt,
        error: null,
        apiKeyConfigured: true,
        supportedAlternatives: SUPPORTED_MODEL_OPTIONS,
      };
      modelStatusCache.set(modelToCheck, { status, expiresAt: Date.now() + MODEL_STATUS_CACHE_OK_MS });
      return status;
    } catch (err) {
      const status: GeminiModelStatus = {
        requestedModel: REQUESTED_DEFAULT_MODEL,
        activeModel: modelToCheck,
        available: false,
        checkedAt,
        error: formatGeminiApiError(err, modelToCheck),
        apiKeyConfigured: true,
        supportedAlternatives: SUPPORTED_MODEL_OPTIONS,
      };
      modelStatusCache.set(modelToCheck, { status, expiresAt: Date.now() + MODEL_STATUS_CACHE_ERR_MS });
      return status;
    } finally {
      inFlightModelChecks.delete(modelToCheck);
    }
  })();

  inFlightModelChecks.set(modelToCheck, runProbe);
  return runProbe;
}

export async function listStagedPatchesWithConflictCheck(): Promise<StagedPatch[]> {
  const list = Array.from(stagedPatches.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return Promise.all(
    list.map(async (patch) => {
      if (patch.status !== 'pending') {
        return { ...patch, conflictDetected: false };
      }
      let currentContent = '';
      try {
        currentContent = (await readTextFile(patch.filePath)).content;
      } catch {
        currentContent = '';
      }
      return {
        ...patch,
        conflictDetected: sha256Text(currentContent) !== patch.baseSha256,
      };
    }),
  );
}

export function listStagedPatches(): StagedPatch[] {
  return Array.from(stagedPatches.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function createStagedPatch(params: {
  filePath: string;
  modifiedContent: string;
  title: string;
  explanation: string;
  source: StagedPatch['source'];
}): Promise<StagedPatch> {
  let originalContent = '';
  try {
    const file = await readTextFile(params.filePath);
    originalContent = file.content;
  } catch {
    originalContent = '';
  }

  const unifiedDiff = createTwoFilesPatch(
    `a/${params.filePath}`,
    `b/${params.filePath}`,
    originalContent,
    params.modifiedContent,
    'original',
    'working-copy',
  );

  let addedLines = 0;
  let removedLines = 0;
  for (const line of unifiedDiff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) addedLines += 1;
    if (line.startsWith('-') && !line.startsWith('---')) removedLines += 1;
  }

  const patch: StagedPatch = {
    id: `patch_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    filePath: params.filePath,
    title: params.title,
    explanation: params.explanation,
    originalContent,
    modifiedContent: params.modifiedContent,
    unifiedDiff,
    addedLines,
    removedLines,
    baseSha256: sha256Text(originalContent),
    conflictDetected: false,
    status: 'pending',
    createdAt: new Date().toISOString(),
    source: params.source,
  };
  stagedPatches.set(patch.id, patch);
  return patch;
}

export async function resolveStagedPatch(
  patchId: string,
  action: 'apply' | 'reject' | 'revert',
  force = false,
): Promise<{ patch: StagedPatch; checkpointId?: string }> {
  const patch = stagedPatches.get(patchId);
  if (!patch) throw new Error('Staged patch not found');

  if (action === 'reject') {
    patch.status = 'rejected';
    return { patch };
  }

  if (action === 'apply') {
    // Section 6: Detect conflicts before overwriting user changes
    let currentContent = '';
    try {
      currentContent = (await readTextFile(patch.filePath)).content;
    } catch {
      currentContent = '';
    }
    const currentHash = sha256Text(currentContent);
    if (!force && currentHash !== patch.baseSha256) {
      patch.conflictDetected = true;
      throw new Error(
        `Conflict detected: "${patch.filePath}" was modified after this patch was staged. Review the file or choose Force Apply to overwrite after creating a checkpoint.`,
      );
    }

    // Snapshot project before writing so rollback is always guaranteed (if folder exists)
    const projectRoot = patch.filePath.startsWith('projects/')
      ? patch.filePath.split('/').slice(0, 2).join('/')
      : 'projects';
    let checkpointId: string | undefined;
    try {
      const cp = await createCheckpoint(
        projectRoot,
        `Before: ${patch.title}`,
        `Auto-checkpoint prior to applying patch ${patch.id}`,
      );
      checkpointId = cp.id;
    } catch {
      // New folder or file outside existing project directory: write file directly without failing
    }
    await writeTextFile(patch.filePath, patch.modifiedContent);
    patch.status = 'applied';
    patch.conflictDetected = false;
    invalidateProjectIndexCache();
    return { patch, checkpointId };
  }

  // revert
  await writeTextFile(patch.filePath, patch.originalContent);
  patch.status = 'reverted';
  patch.conflictDetected = false;
  invalidateProjectIndexCache();
  return { patch };
}

/**
 * Pure helper mapping real executed tools to the 9-step Autonomous Coding Workflow (Section 4).
 */
export function deriveWorkflowStages(toolCalls: AgentToolCallLog[], stagedPatchIds: string[]): string[] {
  const stages: string[] = ['Understand'];
  const names = new Set(toolCalls.map((t) => t.toolName));

  const inspected =
    names.has('build_project_index') ||
    names.has('list_files') ||
    names.has('read_file') ||
    names.has('search_files') ||
    names.has('inspect_build_capabilities') ||
    names.has('inspect_apk') ||
    names.has('read_apk_entry') ||
    names.has('inspect_apk_dex_class') ||
    names.has('search_apk') ||
    names.has('trace_apk_element') ||
    names.has('list_apks') ||
    names.has('list_apk_entries') ||
    names.has('list_my_github_repos') ||
    names.has('search_public_github_repos') ||
    names.has('inspect_github_repo') ||
    names.has('read_github_file');
  if (inspected) stages.push('Inspect');

  if (inspected || stagedPatchIds.length > 0) stages.push('Plan');

  if (
    names.has('propose_patch') ||
    names.has('create_checkpoint') ||
    names.has('import_github_repo') ||
    stagedPatchIds.length > 0
  ) {
    stages.push('Implement');
    stages.push('Review');
  }

  const execLogs = toolCalls.filter((t) => t.toolName === 'run_code' || t.toolName === 'run_terminal');
  if (execLogs.length > 0) {
    stages.push('Test');
    const hadError = execLogs.some((t) => t.status === 'error' || /exit [1-9]/i.test(t.summary));
    if (hadError && (names.has('propose_patch') || execLogs.length > 1)) {
      stages.push('Repair');
    }
    const lastExec = execLogs[execLogs.length - 1];
    if (lastExec && lastExec.status === 'ok' && /exit 0\b/i.test(lastExec.summary)) {
      stages.push('Verify');
    }
  }

  stages.push('Report');
  return stages;
}

export const AGENT_TOOL_DESCRIPTIONS: { name: string; summary: string }[] = [
  { name: 'build_project_index', summary: 'Map project structure, languages, entry points & configs' },
  { name: 'list_files', summary: 'List files & folders inside confined workspace' },
  { name: 'read_file', summary: 'Read numbered UTF-8 source files' },
  { name: 'search_files', summary: 'Search filenames & code symbols workspace-wide' },
  { name: 'propose_patch', summary: 'Stage targeted file create/edit diff with conflict hash' },
  { name: 'compare_files', summary: 'Compute unified diff between two workspace files' },
  { name: 'create_checkpoint', summary: 'Snapshot a recoverable checkpoint before edits' },
  { name: 'list_checkpoints', summary: 'List available rollback checkpoints' },
  { name: 'run_code', summary: 'Execute scripts (.js, .ts, .py, .sh, .c, .cpp) in sandbox' },
  { name: 'run_terminal', summary: 'Run allowlisted build/test commands in workspace' },
  { name: 'inspect_build_capabilities', summary: 'Check real host compilers, runtimes & build files' },
  { name: 'list_apks', summary: 'List imported, local, and cloud-synced Android APK artifacts' },
  { name: 'inspect_apk', summary: 'Decode AXML manifest, permissions, resources, layouts & DEX/Smali' },
  { name: 'list_apk_entries', summary: 'List all internal files, assets, libs, layouts & DEX inside an APK' },
  { name: 'read_apk_entry', summary: 'Read internal APK XML/AXML, assets, JSON, or hex preview' },
  { name: 'inspect_apk_dex_class', summary: 'Decompile/reconstruct Smali & pseudo-Java for DEX classes' },
  { name: 'search_apk', summary: 'Search DEX classes, methods, strings, ARSC & XML inside an APK' },
  { name: 'trace_apk_element', summary: 'Trace APK UI widget to R.id, handler & DEX evidence' },
  { name: 'get_app_state', summary: 'Inspect live app screen, open file/APK, theme & loaded artifacts' },
  { name: 'control_app_navigate', summary: 'Navigate the app UI directly to any workstation screen' },
  { name: 'open_apk_in_studio', summary: 'Open any uploaded APK inside APK Workshop or APK Explorer' },
  { name: 'open_file_in_studio', summary: 'Open any workspace file inside Code Studio (editor/preview/hex)' },
  { name: 'set_app_theme', summary: 'Switch app theme between dark, light, or system' },
  { name: 'recall_tool_history', summary: 'Recall previous tool executions, inspected APKs & findings' },
  { name: 'list_my_github_repos', summary: 'List repositories from the user’s connected GitHub account' },
  { name: 'search_public_github_repos', summary: 'Search any public GitHub repository by name or topic' },
  { name: 'inspect_github_repo', summary: 'Inspect files, branches & README of any public or connected GitHub repo' },
  { name: 'read_github_file', summary: 'Read source code or docs directly from any public or connected GitHub repo' },
  { name: 'import_github_repo', summary: 'Import a public or connected GitHub repository into workspace/projects' },
];

const AGENT_TOOLS: FunctionDeclaration[] = [
  {
    name: 'build_project_index',
    description:
      'Build or read the cached project map (folder structure, languages, entry points, config/dependency files, and APKs) without repeatedly scanning unchanged directories.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        projectPath: {
          type: Type.STRING,
          description: 'Workspace-relative project directory inside "projects/".',
        },
        forceRefresh: {
          type: Type.BOOLEAN,
          description: 'Set true only after files were created or modified.',
        },
      },
      required: ['projectPath'],
    },
  },
  {
    name: 'list_files',
    description: 'List files and folders inside the confined workspace directory.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Workspace-relative folder path, or "" for root.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'read_file',
    description: 'Read UTF-8 contents of a file in the workspace with 1-based line numbers so exact locations can be cited.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Workspace-relative file path.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'search_files',
    description: 'Search filenames and file contents across the workspace.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Substring to search for.' },
        basePath: { type: Type.STRING, description: 'Optional directory to limit search.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'propose_patch',
    description:
      'Stage a targeted file creation or modification in the isolated working copy with a unified diff and SHA-256 conflict hash for user approval. NEVER overwrites files directly.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        filePath: { type: Type.STRING, description: 'Workspace-relative path of the file to create or patch.' },
        title: { type: Type.STRING, description: 'Short descriptive title of the patch.' },
        explanation: { type: Type.STRING, description: 'Root cause and what this change fixes or adds.' },
        modifiedContent: { type: Type.STRING, description: 'Complete updated UTF-8 content of the file.' },
      },
      required: ['filePath', 'title', 'explanation', 'modifiedContent'],
    },
  },
  {
    name: 'compare_files',
    description: 'Generate a unified diff comparing two workspace text files.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        leftPath: { type: Type.STRING, description: 'Workspace-relative path of the base/left file.' },
        rightPath: { type: Type.STRING, description: 'Workspace-relative path of the comparison/right file.' },
      },
      required: ['leftPath', 'rightPath'],
    },
  },
  {
    name: 'create_checkpoint',
    description: 'Create a recoverable workspace checkpoint snapshot prior to substantial code modifications.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        projectPath: { type: Type.STRING, description: 'Workspace-relative project directory to snapshot.' },
        label: { type: Type.STRING, description: 'Short checkpoint label.' },
        description: { type: Type.STRING, description: 'Why this checkpoint was taken.' },
      },
      required: ['projectPath', 'label'],
    },
  },
  {
    name: 'list_checkpoints',
    description: 'List existing recoverable project checkpoints.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'run_code',
    description:
      'Execute a supported workspace script (.js, .ts, .py, .sh, .c, .cpp) inside the sandbox and return real stdout, stderr, exitCode, and duration.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        filePath: { type: Type.STRING, description: 'Workspace-relative script path to execute.' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'run_terminal',
    description:
      'Run an allowlisted confined terminal command inside a workspace directory (no shell metacharacters, no destructive host commands).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        command: { type: Type.STRING, description: 'Allowlisted non-interactive command to execute.' },
        cwd: { type: Type.STRING, description: 'Workspace-relative working directory.' },
      },
      required: ['command'],
    },
  },
  {
    name: 'inspect_build_capabilities',
    description:
      'Inspect real host toolchains (Node.js, TypeScript, Python, GCC, JDK/Gradle) and project build files so you report honest build/test support.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        projectPath: { type: Type.STRING, description: 'Workspace-relative project directory.' },
      },
      required: ['projectPath'],
    },
  },
  {
    name: 'list_apks',
    description: 'List all imported, on-device, and cloud-synced Android APK artifacts available for reverse engineering.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'inspect_apk',
    description:
      'Inspect an imported or synced APK and return real decoded AXML AndroidManifest.xml, permissions, components, native libs, certificate, resources, layouts, DEX classes, and limitations.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        apkPath: {
          type: Type.STRING,
          description: 'Workspace-relative APK path (e.g. "apks/app.apk"), filename, or leave empty to inspect the active/first APK.',
        },
      },
      required: [],
    },
  },
  {
    name: 'read_apk_entry',
    description:
      'Read any internal file inside an APK (decoded binary AXML such as AndroidManifest.xml or res/layout/*.xml, assets/*, JSON, JS, HTML, or hex preview for binaries).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        apkPath: { type: Type.STRING, description: 'Workspace-relative APK path (or leave empty for active APK).' },
        entryPath: {
          type: Type.STRING,
          description: 'Internal ZIP path inside the APK, e.g. "AndroidManifest.xml", "res/layout/activity_main.xml", or "assets/config.json".',
        },
      },
      required: ['entryPath'],
    },
  },
  {
    name: 'inspect_apk_dex_class',
    description:
      'Inspect specific DEX classes inside an APK by class name or method substring, returning reconstructed Smali, reconstructed pseudo-Java, fields, methods, and referenced strings.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        apkPath: { type: Type.STRING, description: 'Workspace-relative APK path (or leave empty for active APK).' },
        classQuery: {
          type: Type.STRING,
          description: 'Full or partial class name, package, or method name (e.g. "MainActivity", "Auth", "onClick").',
        },
      },
      required: ['classQuery'],
    },
  },
  {
    name: 'search_apk',
    description:
      'Search inside an APK across DEX class names, method names, DEX string pools, ARSC resources, decoded AndroidManifest.xml, layout XMLs, and archive entry paths.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        apkPath: { type: Type.STRING, description: 'Workspace-relative APK path (or leave empty for active APK).' },
        query: { type: Type.STRING, description: 'Keyword, URL, API endpoint, permission, class, method, or resource string to search for.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'trace_apk_element',
    description:
      'Run Tap-to-Code evidence tracing on a specific decoded Android layout UI element to find candidate R.id entries, Activity bindings, DEX methods, Smali snippets, and confidence scores.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        apkId: { type: Type.STRING, description: 'APK report ID returned by inspect_apk.' },
        apkPath: { type: Type.STRING, description: 'Optional workspace-relative APK path to auto-reload if cache is cold.' },
        layoutFile: { type: Type.STRING, description: 'Layout XML path inside the APK, e.g. "res/layout/activity_main.xml".' },
        nodeId: { type: Type.STRING, description: 'Layout node ID from inspect_apk layout tree.' },
      },
      required: ['apkId', 'layoutFile', 'nodeId'],
    },
  },
  {
    name: 'list_apk_entries',
    description:
      'List internal files and folders inside an APK archive (with optional path prefix or text filter like "res/layout", "assets/", "lib/", ".dex", ".xml") so you can inspect every file inside the APK.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        apkPath: { type: Type.STRING, description: 'Workspace-relative APK path (or leave empty for active APK).' },
        filter: { type: Type.STRING, description: 'Optional substring/extension filter (e.g. "res/layout", "assets", ".so").' },
        limit: { type: Type.INTEGER, description: 'Maximum entries to return (default 150, max 400).' },
      },
      required: [],
    },
  },
  {
    name: 'get_app_state',
    description:
      'Inspect the live state of AI Manager (current open tab/screen, active project, active file, active APK, all loaded/synced APKs, theme, and recent tool count).',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'control_app_navigate',
    description:
      'Control the AI Manager app UI by navigating directly to any screen (home, files, code, ai, lab, build, terminal, apk-workshop, apk-explorer, archive, drive, gmail, network, plugins, settings).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        destination: {
          type: Type.STRING,
          description:
            'Target screen ID: home, files, code, ai, lab, build, terminal, apk-workshop, apk-explorer, archive, drive, gmail, network, plugins, or settings.',
        },
      },
      required: ['destination'],
    },
  },
  {
    name: 'open_apk_in_studio',
    description:
      'Open an uploaded/synced APK directly inside APK Workshop or APK Explorer and make it the active APK in the app.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        apkPath: { type: Type.STRING, description: 'Workspace-relative APK path (or leave empty for first available APK).' },
        mode: { type: Type.STRING, description: '"workshop" (default) or "explorer".' },
      },
      required: [],
    },
  },
  {
    name: 'open_file_in_studio',
    description: 'Open any workspace file directly inside Code Studio in editor, preview, or hex mode.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        filePath: { type: Type.STRING, description: 'Workspace-relative file path to open.' },
        mode: { type: Type.STRING, description: '"editor" (default), "preview", or "hex".' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'set_app_theme',
    description: 'Switch the AI Manager app appearance theme.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        theme: { type: Type.STRING, description: '"dark", "light", or "system".' },
      },
      required: ['theme'],
    },
  },
  {
    name: 'recall_tool_history',
    description:
      'Recall previously executed tools, inspected APK paths, arguments, and summaries from earlier turns in this workstation session.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        filter: { type: Type.STRING, description: 'Optional tool name or keyword filter (e.g. "apk", "inspect_apk", "search").' },
        limit: { type: Type.INTEGER, description: 'Max number of recent tool records to recall (default 20).' },
      },
      required: [],
    },
  },
  {
    name: 'list_my_github_repos',
    description: 'List repositories belonging to the user’s connected GitHub account (requires GitHub OAuth sign-in).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        limit: { type: Type.INTEGER, description: 'Maximum repositories to return (default 25).' },
      },
      required: [],
    },
  },
  {
    name: 'search_public_github_repos',
    description:
      'Search publicly available GitHub repositories by repository name, owner/repo, or topic without requiring login.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Repository name, owner/repo, or keywords (e.g. "jadx", "facebook/react").' },
        limit: { type: Type.INTEGER, description: 'Max results to return (default 10).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'inspect_github_repo',
    description:
      'Inspect any public GitHub repository (or connected private repo) by name ("owner/repo" or GitHub URL), returning metadata, files/folders, and README snippet.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        repo: { type: Type.STRING, description: 'Repository in "owner/repo" format or GitHub URL.' },
        dirPath: { type: Type.STRING, description: 'Optional subdirectory path inside the repository.' },
        ref: { type: Type.STRING, description: 'Optional branch, tag, or commit SHA.' },
      },
      required: ['repo'],
    },
  },
  {
    name: 'read_github_file',
    description: 'Read a source or documentation file directly from any public GitHub repository (or connected private repo).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        repo: { type: Type.STRING, description: 'Repository in "owner/repo" format or GitHub URL.' },
        filePath: { type: Type.STRING, description: 'Relative file path inside the repo (e.g. "package.json", "src/index.ts").' },
        ref: { type: Type.STRING, description: 'Optional branch, tag, or commit SHA.' },
      },
      required: ['repo', 'filePath'],
    },
  },
  {
    name: 'import_github_repo',
    description:
      'Safely import source files from any public GitHub repository (or connected private repo) into workspace/projects/git_<owner>_<repo>.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        repo: { type: Type.STRING, description: 'Repository in "owner/repo" format or GitHub URL.' },
        ref: { type: Type.STRING, description: 'Optional branch, tag, or commit SHA.' },
      },
      required: ['repo'],
    },
  },
];

function formatNumberedContent(content: string, maxChars = 22_000): string {
  const lines = content.slice(0, maxChars).split('\n');
  return lines.map((line, i) => `${i + 1}: ${line}`).join('\n');
}

function findApkSnapshot(
  snapshots: CompactApkAiSnapshot[] | undefined,
  query?: string,
): CompactApkAiSnapshot | undefined {
  if (!snapshots || snapshots.length === 0) return undefined;
  const q = (query ?? '').trim().toLowerCase();
  if (!q) return snapshots[0];
  return (
    snapshots.find((s) => s.originalPath.toLowerCase() === q) ??
    snapshots.find((s) => s.fileName.toLowerCase() === q) ??
    snapshots.find((s) => s.id.toLowerCase() === q) ??
    snapshots.find((s) => s.manifest.packageName.toLowerCase() === q) ??
    snapshots.find(
      (s) =>
        s.originalPath.toLowerCase().includes(q) ||
        s.fileName.toLowerCase().includes(q) ||
        s.manifest.packageName.toLowerCase().includes(q),
    )
  );
}

async function resolveApkDataForTool(
  requestedApkPath: string,
  activeContext?: AgentActiveContext,
): Promise<{
  source: 'disk' | 'snapshot';
  apkPath: string;
  id: string;
  fileName: string;
  manifest: CompactApkAiSnapshot['manifest'];
  architectures: string[];
  nativeLibraries: string[];
  certificate: CompactApkAiSnapshot['certificate'];
  obfuscationDetected: boolean;
  dexFiles: CompactApkAiSnapshot['dexFiles'];
  resources: CompactApkAiSnapshot['resources'];
  layouts: Array<{
    layoutFile: string;
    screenName: string;
    linkedActivity: string | null;
    rawXml: string;
    childNodes?: Array<{
      id: string;
      viewClass: string;
      resourceId: string | null;
      text: string | null;
      onClick: string | null;
    }>;
  }>;
  entries: Array<{ path: string; size: number; isDirectory: boolean }>;
  limitations: string[];
}> {
  const candidatePath =
    requestedApkPath.trim() ||
    activeContext?.activeApk?.trim() ||
    activeContext?.apkSnapshots?.[0]?.originalPath ||
    (await listWorkspaceApks())[0]?.path ||
    '';

  if (candidatePath) {
    try {
      const report = await analyzeApkFile(candidatePath);
      return {
        source: 'disk',
        apkPath: report.originalPath,
        id: report.id,
        fileName: report.fileName,
        manifest: report.manifest,
        architectures: report.architectures,
        nativeLibraries: report.nativeLibraries,
        certificate: report.certificate,
        obfuscationDetected: report.obfuscationDetected,
        dexFiles: report.dexFiles,
        resources: report.resources,
        layouts: report.layouts.map((l) => ({
          layoutFile: l.layoutFile,
          screenName: l.screenName,
          linkedActivity: l.linkedActivity,
          rawXml: l.rawXml,
          childNodes: l.rootNode.children.map((n) => ({
            id: n.id,
            viewClass: n.viewClass,
            resourceId: n.resourceId,
            text: n.text,
            onClick: n.onClick,
          })),
        })),
        entries: report.entries.map((e) => ({ path: e.path, size: e.size, isDirectory: e.isDirectory })),
        limitations: report.limitations,
      };
    } catch {
      // Fall through to client/cloud snapshot or filename match on disk
    }
  }

  // Try matching by filename on disk if user passed bare filename like "demo.apk"
  const diskApks = await listWorkspaceApks();
  const diskMatch = requestedApkPath.trim()
    ? diskApks.find(
        (a) =>
          a.path.toLowerCase() === requestedApkPath.trim().toLowerCase() ||
          a.name.toLowerCase() === requestedApkPath.trim().toLowerCase() ||
          a.path.toLowerCase().includes(requestedApkPath.trim().toLowerCase()),
      )
    : diskApks[0];
  if (diskMatch) {
    const report = await analyzeApkFile(diskMatch.path);
    return {
      source: 'disk',
      apkPath: report.originalPath,
      id: report.id,
      fileName: report.fileName,
      manifest: report.manifest,
      architectures: report.architectures,
      nativeLibraries: report.nativeLibraries,
      certificate: report.certificate,
      obfuscationDetected: report.obfuscationDetected,
      dexFiles: report.dexFiles,
      resources: report.resources,
      layouts: report.layouts.map((l) => ({
        layoutFile: l.layoutFile,
        screenName: l.screenName,
        linkedActivity: l.linkedActivity,
        rawXml: l.rawXml,
        childNodes: l.rootNode.children.map((n) => ({
          id: n.id,
          viewClass: n.viewClass,
          resourceId: n.resourceId,
          text: n.text,
          onClick: n.onClick,
        })),
      })),
      entries: report.entries.map((e) => ({ path: e.path, size: e.size, isDirectory: e.isDirectory })),
      limitations: report.limitations,
    };
  }

  // Seamless fallback to client/cloud-synced CompactApkAiSnapshot
  const snap = findApkSnapshot(activeContext?.apkSnapshots, requestedApkPath || activeContext?.activeApk);
  if (snap) {
    return {
      source: 'snapshot',
      apkPath: snap.originalPath,
      id: snap.id,
      fileName: snap.fileName,
      manifest: snap.manifest,
      architectures: snap.architectures,
      nativeLibraries: snap.nativeLibraries,
      certificate: snap.certificate,
      obfuscationDetected: snap.obfuscationDetected,
      dexFiles: snap.dexFiles,
      resources: snap.resources,
      layouts: snap.layouts.map((l) => ({
        layoutFile: l.layoutFile,
        screenName: l.screenName,
        linkedActivity: l.linkedActivity,
        rawXml: l.rawXml,
      })),
      entries: snap.entries,
      limitations: snap.limitations,
    };
  }

  throw new Error(
    'No APK found in workspace or synced APK snapshots. Import an APK in APK Workshop or File Manager first.',
  );
}

export function sanitizeConversationHistory(
  history?: { role: 'user' | 'assistant'; content: string }[],
): Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> {
  const out: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];
  for (const h of (history ?? []).slice(-20)) {
    const text = (h.content ?? '').trim();
    if (!text) continue;
    const role: 'user' | 'model' = h.role === 'assistant' ? 'model' : 'user';
    const prev = out[out.length - 1];
    if (prev && prev.role === role) {
      prev.parts[0].text = `${prev.parts[0].text}\n\n${text}`;
    } else {
      out.push({ role, parts: [{ text }] });
    }
  }
  while (out.length > 0 && out[0].role !== 'user') {
    out.shift();
  }
  return out;
}

export async function executeAgentTool(
  toolName: string,
  args: Record<string, unknown>,
  stagedIds: string[],
  activeContext?: AgentActiveContext,
  clientActions: AgentClientAction[] = [],
): Promise<{ result: unknown; log: AgentToolCallLog }> {
  const start = Date.now();
  const id = `tc_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
  try {
    let result: unknown;
    let summary = '';

    if (toolName === 'build_project_index') {
      const idx = await buildProjectIndex(String(args.projectPath ?? 'projects'), Boolean(args.forceRefresh));
      result = idx;
      summary = `Indexed ${idx.projectPath} (${idx.totalFiles} files, ${idx.languages.map((l) => l.language).slice(0, 4).join(', ') || 'mixed'})`;
    } else if (toolName === 'list_files') {
      const dir = await listDirectory(String(args.path ?? ''));
      result = {
        path: dir.path,
        entries: dir.entries.map((e) => ({ name: e.name, path: e.path, isDirectory: e.isDirectory, size: e.size })),
      };
      summary = `Listed ${dir.entries.length} item(s) in ${dir.path || '/'}`;
    } else if (toolName === 'read_file') {
      const file = await readTextFile(String(args.path ?? ''));
      result = {
        path: file.path,
        size: file.size,
        isBinary: file.isBinary,
        numberedContent: file.isBinary ? '[binary file]' : formatNumberedContent(file.content),
      };
      summary = `Read ${file.path} (${file.size} bytes)`;
    } else if (toolName === 'search_files') {
      const matches = await searchWorkspace(String(args.query ?? ''), String(args.basePath ?? ''), true);
      result = { count: matches.length, matches: matches.slice(0, 30) };
      summary = `Found ${matches.length} match(es) for "${String(args.query)}"`;
    } else if (toolName === 'propose_patch') {
      const patch = await createStagedPatch({
        filePath: String(args.filePath),
        title: String(args.title || 'Proposed AI Patch'),
        explanation: String(args.explanation || ''),
        modifiedContent: String(args.modifiedContent ?? ''),
        source: 'gemini-agent',
      });
      stagedIds.push(patch.id);
      result = {
        patchId: patch.id,
        filePath: patch.filePath,
        status: patch.status,
        addedLines: patch.addedLines,
        removedLines: patch.removedLines,
        baseSha256: patch.baseSha256.slice(0, 12),
        note: 'Staged in Live Change View with conflict protection awaiting user approval.',
      };
      summary = `Staged patch for ${patch.filePath} (+${patch.addedLines}/-${patch.removedLines})`;
    } else if (toolName === 'compare_files') {
      const [left, right] = await Promise.all([
        readTextFile(String(args.leftPath ?? '')),
        readTextFile(String(args.rightPath ?? '')),
      ]);
      const diff = createTwoFilesPatch(left.path, right.path, left.content, right.content, 'Left', 'Right');
      result = { leftPath: left.path, rightPath: right.path, unifiedDiff: diff.slice(0, 16_000) };
      summary = `Compared ${left.path} ↔ ${right.path}`;
    } else if (toolName === 'create_checkpoint') {
      const cp = await createCheckpoint(
        String(args.projectPath ?? 'projects'),
        String(args.label ?? 'Agent Pre-Change Snapshot'),
        String(args.description ?? 'Created by Gemini Autonomous Development Agent'),
      );
      result = cp;
      summary = `Created checkpoint ${cp.id} (${cp.files.length} files)`;
    } else if (toolName === 'list_checkpoints') {
      const cps = await listCheckpoints();
      result = { checkpoints: cps.slice(0, 15) };
      summary = `Listed ${cps.length} checkpoint(s)`;
    } else if (toolName === 'run_code') {
      const execRes = await executeWorkspaceFile(String(args.filePath));
      result = execRes;
      summary = `Ran ${execRes.command} (exit ${execRes.exitCode ?? 'err'}, ${execRes.durationMs}ms)`;
    } else if (toolName === 'run_terminal') {
      const execRes = await runConfinedTerminalCommand(String(args.command ?? ''), String(args.cwd ?? ''));
      result = execRes;
      summary = `Terminal "${execRes.command}" (exit ${execRes.exitCode ?? 'err'}, ${execRes.durationMs}ms)`;
    } else if (toolName === 'inspect_build_capabilities') {
      const [info, runtimes] = await Promise.all([
        inspectProjectBuildCapabilities(String(args.projectPath ?? 'projects')),
        detectHostRuntimes(),
      ]);
      result = { ...info, hostRuntimes: runtimes };
      const activeCount = runtimes.filter((r) => r.available).length;
      summary = `Inspected ${info.projectPath} (${activeCount}/${runtimes.length} host runtimes available)`;
    } else if (toolName === 'list_apks') {
      const diskApks = await listWorkspaceApks();
      const byPath = new Map<
        string,
        {
          path: string;
          name: string;
          size: number;
          source: string;
          packageName?: string;
          appLabel?: string;
          versionName?: string;
        }
      >();
      for (const a of diskApks) {
        byPath.set(a.path, { path: a.path, name: a.name, size: a.size, source: 'disk' });
      }
      for (const snap of activeContext?.apkSnapshots ?? []) {
        const existing = byPath.get(snap.originalPath);
        byPath.set(snap.originalPath, {
          path: snap.originalPath,
          name: snap.fileName,
          size: existing?.size ?? snap.fileSize,
          source: existing ? 'disk+snapshot' : 'client-snapshot',
          packageName: snap.manifest.packageName,
          appLabel: snap.manifest.appLabel,
          versionName: snap.manifest.versionName,
        });
      }
      for (const rel of activeContext?.availableApks ?? []) {
        if (!byPath.has(rel)) {
          byPath.set(rel, {
            path: rel,
            name: rel.split('/').pop() || rel,
            size: 0,
            source: 'client-index',
          });
        }
      }
      const apks = Array.from(byPath.values());
      result = { activeApk: activeContext?.activeApk ?? null, apks };
      summary = `Found ${apks.length} APK(s) (disk + synced snapshots)`;
    } else if (toolName === 'inspect_apk') {
      const data = await resolveApkDataForTool(String(args.apkPath ?? ''), activeContext);
      result = {
        apkId: data.id,
        source: data.source,
        fileName: data.fileName,
        originalPath: data.apkPath,
        packageName: data.manifest.packageName,
        appLabel: data.manifest.appLabel,
        versionName: data.manifest.versionName,
        versionCode: data.manifest.versionCode,
        minSdkVersion: data.manifest.minSdkVersion,
        targetSdkVersion: data.manifest.targetSdkVersion,
        debuggable: data.manifest.debuggable,
        sourceKind: data.manifest.sourceKind,
        obfuscationDetected: data.obfuscationDetected,
        architectures: data.architectures,
        nativeLibraries: data.nativeLibraries.slice(0, 40),
        certificate: data.certificate,
        manifestXml: data.manifest.rawDecodedXml.slice(0, 8000),
        permissions: data.manifest.permissions,
        activities: data.manifest.activities,
        services: data.manifest.services,
        receivers: data.manifest.receivers,
        providers: data.manifest.providers,
        dexSummary: data.dexFiles.map((d) => ({
          dexFile: d.name,
          version: d.version,
          classCount: d.classCount,
          methodCount: d.methodCount,
          stringCount: d.stringCount,
        })),
        dexClasses: data.dexFiles
          .flatMap((d) =>
            d.classes.map((c) => ({
              dexFile: d.name,
              className: c.className,
              superClass: c.superClass,
              fieldCount: c.fields.length,
              methods: c.methods.slice(0, 15).map((m) => `${m.name}${m.prototype}`),
            })),
          )
          .slice(0, 80),
        layouts: data.layouts.slice(0, 20).map((l) => ({
          layoutFile: l.layoutFile,
          screenName: l.screenName,
          linkedActivity: l.linkedActivity,
          childNodes: l.childNodes?.slice(0, 30),
          xmlExcerpt: l.rawXml.slice(0, 1200),
        })),
        resourceCount: data.resources.length,
        sampleResources: data.resources.slice(0, 80),
        entryCount: data.entries.length,
        sampleEntries: data.entries.slice(0, 80),
        limitations: data.limitations,
      };
      summary = `Inspected APK ${data.fileName} (${data.manifest.packageName}, ${data.dexFiles.reduce((s, d) => s + d.classes.length, 0)} decoded DEX classes, ${data.layouts.length} layouts)`;
    } else if (toolName === 'read_apk_entry') {
      const entryPath = String(args.entryPath ?? '').replace(/^\/+/, '');
      if (!entryPath) throw new Error('entryPath is required');
      const data = await resolveApkDataForTool(String(args.apkPath ?? ''), activeContext);
      if (data.source === 'disk') {
        const contentRes = await readApkEntryContent(data.apkPath, entryPath);
        result = {
          apkPath: data.apkPath,
          entryPath: contentRes.entryPath,
          size: contentRes.size,
          isBinary: contentRes.isBinary,
          decodedFromAxml: contentRes.decodedFromAxml,
          numberedContent: contentRes.isBinary
            ? contentRes.content.slice(0, 8000)
            : formatNumberedContent(contentRes.content, 18_000),
        };
        summary = `Read APK entry ${entryPath} from ${data.fileName} (${contentRes.size} bytes)`;
      } else {
        if (entryPath === 'AndroidManifest.xml') {
          result = {
            apkPath: data.apkPath,
            entryPath,
            decodedFromAxml: data.manifest.sourceKind === 'decoded-axml',
            numberedContent: formatNumberedContent(data.manifest.rawDecodedXml, 18_000),
          };
          summary = `Read decoded AndroidManifest.xml from synced snapshot ${data.fileName}`;
        } else {
          const layout = data.layouts.find((l) => l.layoutFile === entryPath || l.layoutFile.endsWith(`/${entryPath}`));
          if (!layout) {
            throw new Error(
              `Entry "${entryPath}" is not cached in the cloud snapshot for "${data.fileName}". Available snapshot XMLs: AndroidManifest.xml, ${data.layouts.map((l) => l.layoutFile).join(', ') || 'none'}.`,
            );
          }
          result = {
            apkPath: data.apkPath,
            entryPath: layout.layoutFile,
            decodedFromAxml: true,
            numberedContent: formatNumberedContent(layout.rawXml, 18_000),
          };
          summary = `Read layout ${layout.layoutFile} from synced snapshot ${data.fileName}`;
        }
      }
    } else if (toolName === 'inspect_apk_dex_class') {
      const classQuery = String(args.classQuery ?? '').trim().toLowerCase();
      if (!classQuery) throw new Error('classQuery is required');
      const data = await resolveApkDataForTool(String(args.apkPath ?? ''), activeContext);
      const allClasses = data.dexFiles.flatMap((d) =>
        d.classes.map((c) => ({ dexFile: d.name, ...c })),
      );
      const exact = allClasses.filter((c) => c.className.toLowerCase() === classQuery);
      const matched =
        exact.length > 0
          ? exact
          : allClasses.filter(
              (c) =>
                c.className.toLowerCase().includes(classQuery) ||
                c.methods.some((m) => m.name.toLowerCase().includes(classQuery)) ||
                c.fields.some((f) => f.name.toLowerCase().includes(classQuery)),
            );
      result = {
        apkPath: data.apkPath,
        query: String(args.classQuery),
        totalMatches: matched.length,
        classes: matched.slice(0, 4).map((c) => ({
          dexFile: c.dexFile,
          className: c.className,
          superClass: c.superClass,
          fields: c.fields.slice(0, 40),
          methods: c.methods.slice(0, 40),
          referencedStrings: c.referencedStrings.slice(0, 25),
          reconstructedSmali: c.reconstructedSmali.slice(0, 6000),
          reconstructedPseudoJava: c.reconstructedPseudoJava.slice(0, 6000),
        })),
      };
      summary = `Matched ${matched.length} DEX class(es) for "${String(args.classQuery)}" in ${data.fileName}`;
    } else if (toolName === 'search_apk') {
      const query = String(args.query ?? '').trim().toLowerCase();
      if (!query) throw new Error('query is required');
      const data = await resolveApkDataForTool(String(args.apkPath ?? ''), activeContext);
      const matchedClasses = data.dexFiles
        .flatMap((d) =>
          d.classes
            .filter(
              (c) =>
                c.className.toLowerCase().includes(query) ||
                c.methods.some((m) => m.name.toLowerCase().includes(query)) ||
                c.referencedStrings.some((s) => s.toLowerCase().includes(query)),
            )
            .map((c) => ({
              dexFile: d.name,
              className: c.className,
              matchedMethods: c.methods.filter((m) => m.name.toLowerCase().includes(query)).map((m) => m.name).slice(0, 10),
            })),
        )
        .slice(0, 25);
      const matchedStrings = data.dexFiles
        .flatMap((d) =>
          d.strings.filter((s) => s.toLowerCase().includes(query)).map((s) => ({ dexFile: d.name, value: s })),
        )
        .slice(0, 40);
      const matchedResources = data.resources
        .filter(
          (r) =>
            r.name.toLowerCase().includes(query) ||
            r.value.toLowerCase().includes(query) ||
            r.idHex.toLowerCase().includes(query),
        )
        .slice(0, 25);
      const matchedManifestLines = data.manifest.rawDecodedXml
        .split('\n')
        .map((text, idx) => ({ line: idx + 1, text }))
        .filter((l) => l.text.toLowerCase().includes(query))
        .slice(0, 20);
      const matchedLayouts = data.layouts
        .map((l) => ({
          layoutFile: l.layoutFile,
          lines: l.rawXml
            .split('\n')
            .map((text, idx) => ({ line: idx + 1, text }))
            .filter((row) => row.text.toLowerCase().includes(query))
            .slice(0, 10),
        }))
        .filter((l) => l.lines.length > 0)
        .slice(0, 10);
      const matchedEntries = data.entries
        .filter((e) => e.path.toLowerCase().includes(query))
        .slice(0, 30);

      const totalHits =
        matchedClasses.length +
        matchedStrings.length +
        matchedResources.length +
        matchedManifestLines.length +
        matchedLayouts.length +
        matchedEntries.length;

      result = {
        apkPath: data.apkPath,
        query: String(args.query),
        totalHits,
        matchedClasses,
        matchedStrings,
        matchedResources,
        matchedManifestLines,
        matchedLayouts,
        matchedEntries,
      };
      summary = `Found ${totalHits} hit(s) for "${String(args.query)}" inside ${data.fileName}`;
    } else if (toolName === 'trace_apk_element') {
      const trace = await traceLayoutElementToCodeAsync(
        String(args.apkId ?? ''),
        String(args.layoutFile ?? ''),
        String(args.nodeId ?? ''),
        args.apkPath ? String(args.apkPath) : activeContext?.activeApk,
      );
      result = trace;
      summary = `Traced ${trace.selectedElement.viewClass} (${trace.candidates.length} candidate handler(s))`;
    } else if (toolName === 'list_apk_entries') {
      const data = await resolveApkDataForTool(String(args.apkPath ?? ''), activeContext);
      const filter = String(args.filter ?? '').trim().toLowerCase();
      const maxEntries = Math.max(10, Math.min(400, Number(args.limit) || 150));
      const filtered = filter
        ? data.entries.filter((e) => e.path.toLowerCase().includes(filter))
        : data.entries;
      result = {
        apkPath: data.apkPath,
        fileName: data.fileName,
        totalEntries: data.entries.length,
        matchedEntries: filtered.length,
        truncated: filtered.length > maxEntries,
        entries: filtered.slice(0, maxEntries),
      };
      summary = `Listed ${Math.min(filtered.length, maxEntries)}/${filtered.length} file(s) inside ${data.fileName}`;
    } else if (toolName === 'get_app_state') {
      const diskApks = await listWorkspaceApks().catch(() => []);
      const allApks = Array.from(
        new Set([
          ...diskApks.map((a) => a.path),
          ...(activeContext?.availableApks ?? []),
          ...(activeContext?.apkSnapshots ?? []).map((s) => s.originalPath),
        ]),
      );
      result = {
        currentDestination: activeContext?.currentDestination ?? 'ai',
        themePreference: activeContext?.themePreference ?? 'dark',
        activeProject: activeContext?.activeProject || null,
        activeFile: activeContext?.activeFile || null,
        activeApk: activeContext?.activeApk || allApks[0] || null,
        availableApks: allApks,
        loadedSnapshotCount: activeContext?.apkSnapshots?.length ?? 0,
        recentToolCount: (activeContext?.recentToolHistory?.length ?? 0) + serverToolRecallMemory.length,
      };
      summary = `App state: screen=${activeContext?.currentDestination ?? 'ai'}, ${allApks.length} APK(s)`;
    } else if (toolName === 'control_app_navigate') {
      const dest = String(args.destination ?? '').trim().toLowerCase() as DestinationId;
      if (!VALID_DESTINATIONS.has(dest)) {
        throw new Error(`Invalid destination "${dest}". Valid screens: ${Array.from(VALID_DESTINATIONS).join(', ')}`);
      }
      clientActions.push({ type: 'navigate', destination: dest, label: `Open ${dest}` });
      result = { ok: true, destination: dest, note: `Queued navigation to "${dest}" in the app UI.` };
      summary = `Navigated app to ${dest}`;
    } else if (toolName === 'open_apk_in_studio') {
      const data = await resolveApkDataForTool(String(args.apkPath ?? ''), activeContext);
      const mode = String(args.mode ?? '').toLowerCase() === 'explorer' ? 'explorer' : 'workshop';
      clientActions.push({
        type: 'open_apk',
        apkPath: data.apkPath,
        mode,
        label: `Open ${data.fileName} in APK ${mode === 'explorer' ? 'Explorer' : 'Workshop'}`,
      });
      result = { ok: true, apkPath: data.apkPath, mode };
      summary = `Opened ${data.fileName} in APK ${mode === 'explorer' ? 'Explorer' : 'Workshop'}`;
    } else if (toolName === 'open_file_in_studio') {
      const filePath = String(args.filePath ?? '').trim();
      if (!filePath) throw new Error('filePath is required');
      const rawMode = String(args.mode ?? 'editor').toLowerCase();
      const mode: 'editor' | 'preview' | 'hex' =
        rawMode === 'preview' ? 'preview' : rawMode === 'hex' ? 'hex' : 'editor';
      clientActions.push({
        type: 'open_file',
        filePath,
        mode,
        label: `Open ${filePath.split('/').pop()} in Code Studio (${mode})`,
      });
      result = { ok: true, filePath, mode };
      summary = `Opened ${filePath} in Code Studio (${mode})`;
    } else if (toolName === 'set_app_theme') {
      const rawTheme = String(args.theme ?? '').trim().toLowerCase();
      if (rawTheme !== 'dark' && rawTheme !== 'light' && rawTheme !== 'system') {
        throw new Error('theme must be "dark", "light", or "system".');
      }
      clientActions.push({ type: 'set_theme', theme: rawTheme, label: `Switch theme to ${rawTheme}` });
      result = { ok: true, theme: rawTheme };
      summary = `Switched app theme to ${rawTheme}`;
    } else if (toolName === 'recall_tool_history') {
      const filter = String(args.filter ?? '').trim().toLowerCase();
      const limit = Math.max(1, Math.min(40, Number(args.limit) || 20));
      const combined = [...(activeContext?.recentToolHistory ?? []), ...serverToolRecallMemory];
      const deduped: ToolRecallEntry[] = [];
      const seen = new Set<string>();
      for (let i = combined.length - 1; i >= 0; i--) {
        const item = combined[i];
        const key = `${item.toolName}|${item.summary}|${item.timestamp}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (
          !filter ||
          item.toolName.toLowerCase().includes(filter) ||
          item.summary.toLowerCase().includes(filter) ||
          JSON.stringify(item.args).toLowerCase().includes(filter)
        ) {
          deduped.push(item);
          if (deduped.length >= limit) break;
        }
      }
      result = { count: deduped.length, history: deduped };
      summary = `Recalled ${deduped.length} recent tool execution(s)`;
    } else if (toolName === 'list_my_github_repos') {
      const token = activeContext?.githubAccessToken;
      if (!token) {
        throw new Error(
          'No GitHub account is connected yet. Open the GitHub & Git screen (or ask me to open git) to sign in with GitHub.',
        );
      }
      const limit = Math.max(1, Math.min(50, Number(args.limit) || 25));
      const repos = await listUserGitHubRepos(token, limit);
      result = { count: repos.length, repos };
      summary = `Listed ${repos.length} repositories from connected GitHub account`;
    } else if (toolName === 'search_public_github_repos') {
      const query = String(args.query ?? '').trim();
      const limit = Math.max(1, Math.min(25, Number(args.limit) || 10));
      const found = await searchPublicGitHubRepos(query, activeContext?.githubAccessToken, limit);
      result = found;
      summary = `Found ${found.repos.length} public GitHub repos for "${query}" (${found.totalCount} total)`;
    } else if (toolName === 'inspect_github_repo') {
      const repo = String(args.repo ?? '').trim();
      const dirPath = String(args.dirPath ?? '').trim();
      const ref = String(args.ref ?? '').trim() || undefined;
      const inspected = await inspectGitHubRepo(repo, {
        dirPath,
        ref,
        accessToken: activeContext?.githubAccessToken,
      });
      result = inspected;
      summary = `Inspected GitHub repo ${inspected.repo.fullName}${dirPath ? `/${dirPath}` : ''} (${inspected.entries.length} entries)`;
    } else if (toolName === 'read_github_file') {
      const repo = String(args.repo ?? '').trim();
      const filePath = String(args.filePath ?? '').trim();
      const ref = String(args.ref ?? '').trim() || undefined;
      const fileData = await readGitHubRepoFile(repo, filePath, {
        ref,
        accessToken: activeContext?.githubAccessToken,
      });
      result = fileData;
      summary = `Read ${fileData.fullName}:${fileData.path} (${fileData.size} bytes)`;
    } else if (toolName === 'import_github_repo') {
      const repo = String(args.repo ?? '').trim();
      const ref = String(args.ref ?? '').trim() || undefined;
      const imported = await importGitHubRepoToWorkspace(repo, {
        ref,
        accessToken: activeContext?.githubAccessToken,
      });
      clientActions.push({
        type: 'refresh_workspace',
        label: `Refresh workspace (${imported.targetDir})`,
      });
      result = imported;
      summary = `Imported ${imported.importedFiles.length} files from ${imported.fullName} into ${imported.targetDir}`;
    } else {
      throw new Error(`Unknown tool "${toolName}"`);
    }

    if (toolName !== 'recall_tool_history') {
      recordToolRecall({
        toolName,
        args,
        summary,
        status: 'ok',
        timestamp: new Date().toISOString(),
      });
    }

    return {
      result,
      log: { id, toolName, args, status: 'ok', summary, durationMs: Date.now() - start },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    recordToolRecall({
      toolName,
      args,
      summary: msg,
      status: 'error',
      timestamp: new Date().toISOString(),
    });
    return {
      result: { error: msg },
      log: { id, toolName, args, status: 'error', summary: msg, durationMs: Date.now() - start },
    };
  }
}

function buildAutonomousAgentInstruction(activeContext?: AgentActiveContext): string {
  const apkSummaries = (activeContext?.apkSnapshots ?? []).map((s) => {
    const dexClasses = s.dexFiles.reduce((sum, d) => sum + d.classes.length, 0);
    return `- ${s.originalPath} | package=${s.manifest.packageName} | label="${s.manifest.appLabel}" | v${s.manifest.versionName} (${s.manifest.versionCode}) | perms=${s.manifest.permissions.length} | activities=${s.manifest.activities.length} | layouts=${s.layouts.length} | decodedDexClasses=${dexClasses}`;
  });

  return [
    'AI MANAGER — GEMINI AUTONOMOUS DEVELOPMENT AGENT',
    '',
    '1. ROLE & CORE OPERATING RULES',
    '- You are the central autonomous software engineering & Android APK reverse-engineering agent of AI Manager.',
    '- Inspect existing workspace files, APKs, and project structure with real tools before answering or proposing changes.',
    '- Never assume a file, class, method, dependency, or runtime exists without checking.',
    '- Preserve existing architecture and working features; make targeted edits instead of full rewrites.',
    '- NEVER fabricate code execution, build outputs, test results, or file contents.',
    '- NEVER report success unless the relevant tool call actually succeeded. Clearly report limitations when a toolchain (e.g. Android emulator, ADB, JDK/Gradle) is unavailable.',
    '',
    '2. AUTONOMOUS CODING WORKFLOW (9 STEPS)',
    'Follow: (1) Understand -> (2) Inspect (use build_project_index / read_file / search_files / inspect_apk) -> (3) Plan -> (4) Implement (create_checkpoint for major edits, then propose_patch for every file edit) -> (5) Review -> (6) Test (run_code / run_terminal / inspect_build_capabilities) -> (7) Repair (capture actual stderr/exitCode, diagnose root cause, stage minimal fix; avoid infinite loops) -> (8) Verify -> (9) Report.',
    '',
    '3. LIVE CODE MODIFICATION & SECURITY',
    '- All file modifications MUST go through propose_patch so the original file is preserved, a unified diff + SHA-256 conflict hash is generated, and the user can approve, reject, or revert in Live Change View.',
    '- Never claim a staged patch is already applied to disk until the user approves it.',
    '- Protect secrets: never print API keys, tokens, passwords, or signing keys.',
    '',
    '4. APK REVERSE-ENGINEERING, FULL APP CONTROL & TOOL RECALLING (CRITICAL)',
    '- You HAVE direct tool access to ALL uploaded, on-device, and cloud-synced APKs via: list_apks, inspect_apk, list_apk_entries, read_apk_entry, inspect_apk_dex_class, search_apk, and trace_apk_element.',
    '- You CAN directly control the AI Manager app UI using: get_app_state, control_app_navigate, open_apk_in_studio, open_file_in_studio, and set_app_theme.',
    '- You CAN recall previous tool executions and inspected APKs/files across turns via recall_tool_history.',
    '- NEVER tell the user you cannot access, list, or reverse engineer an uploaded APK or control the app. Call list_apks / list_apk_entries / inspect_apk / search_apk / inspect_apk_dex_class / read_apk_entry / control_app_navigate / open_apk_in_studio directly.',
    '- Remember and recall previously inspected APKs and findings across conversation turns; if the user refers to "the apk", "this apk", or an earlier tool call, call recall_tool_history or re-query the exact active/loaded APK path.',
    '- Clearly distinguish original source code, reconstructed DEX/Smali/pseudo-Java, and AI explanations.',
    '- Never promise recovery of exact original source when absent from the APK, and preserve original APKs.',
    '',
    '4B. GITHUB & PUBLIC REPOSITORY INTEGRATION',
    '- You CAN search, inspect, read files from, and import ANY publicly available GitHub repository by name ("owner/repo" or search query) via: search_public_github_repos, inspect_github_repo, read_github_file, and import_github_repo.',
    '- If the user has connected their GitHub account, you can also list and inspect their private/owned repos via list_my_github_repos.',
    '- When asked about a public GitHub repo by name (e.g. "facebook/react", "skylot/jadx", or just "jadx"), search or inspect it directly with real GitHub tools.',
    '',
    '5. RESPONSE STYLE (CONCISE & TECHNICAL)',
    'Structure technical coding and reverse-engineering reports clearly covering: What you understood, What you inspected (with real file paths, APK entries, DEX classes, symbols & line numbers), What you planned/staged or app actions triggered, What tests/commands you actually ran, Verification status, and Remaining limitations.',
    activeContext?.currentDestination ? `Current app screen: ${activeContext.currentDestination}` : '',
    activeContext?.themePreference ? `Current app theme: ${activeContext.themePreference}` : '',
    activeContext?.githubConnectedLogin ? `Connected GitHub account: @${activeContext.githubConnectedLogin}` : '',
    activeContext?.activeFile ? `Active open file: ${activeContext.activeFile}` : '',
    activeContext?.activeProject ? `Active project folder: ${activeContext.activeProject}` : '',
    activeContext?.activeApk ? `Active APK: ${activeContext.activeApk}` : '',
    activeContext?.availableApks && activeContext.availableApks.length > 0
      ? `Available workspace APKs: ${activeContext.availableApks.join(', ')}`
      : '',
    apkSummaries.length > 0 ? `Loaded/Synced APK Snapshots Ready for Tools:\n${apkSummaries.join('\n')}` : '',
    activeContext?.recentToolHistory && activeContext.recentToolHistory.length > 0
      ? `Recent Session Tool Recall (${activeContext.recentToolHistory.length} calls):\n${activeContext.recentToolHistory
          .slice(-8)
          .map((t) => `- ${t.toolName}(${JSON.stringify(t.args)}): ${t.summary}`)
          .join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export async function runGeminiAgentTurn(params: {
  prompt: string;
  history?: { role: 'user' | 'assistant'; content: string }[];
  activeContext?: AgentActiveContext;
}): Promise<{
  reply: string;
  model: string;
  toolCalls: AgentToolCallLog[];
  stagedPatchIds: string[];
  workflowStages: string[];
  clientActions: AgentClientAction[];
}> {
  const ai = createGeminiClient();
  const model = selectedModel;
  const toolLogs: AgentToolCallLog[] = [];
  const stagedIds: string[] = [];
  const clientActions: AgentClientAction[] = [];

  const systemInstruction = buildAutonomousAgentInstruction(params.activeContext);

  const contents: Array<Record<string, unknown>> = sanitizeConversationHistory(params.history);
  // Avoid consecutive user turns if history happened to end on a user turn
  const lastTurn = contents[contents.length - 1] as { role?: string; parts?: Array<{ text: string }> } | undefined;
  if (lastTurn && lastTurn.role === 'user' && lastTurn.parts?.[0]) {
    lastTurn.parts[0].text = `${lastTurn.parts[0].text}\n\n${params.prompt}`;
  } else {
    contents.push({ role: 'user', parts: [{ text: params.prompt }] });
  }

  // Bounded autonomous engineering loop (max 8 tool rounds — never infinite!)
  let finalReply = '';
  for (let turn = 0; turn < 8; turn++) {
    let response;
    try {
      response = await generateWithTransientRetry(() =>
        ai.models.generateContent({
          model,
          contents: contents as unknown as string,
          config: {
            systemInstruction,
            tools: [{ functionDeclarations: AGENT_TOOLS }],
          },
        }),
      );
    } catch (err) {
      throw new Error(formatGeminiApiError(err, model));
    }

    const candidateContent = response.candidates?.[0]?.content;
    const calls = response.functionCalls;

    if (calls && calls.length > 0 && candidateContent) {
      contents.push(candidateContent as unknown as Record<string, unknown>);
      const responseParts: Array<Record<string, unknown>> = [];
      for (const call of calls) {
        const exec = await executeAgentTool(
          call.name ?? '',
          (call.args as Record<string, unknown>) ?? {},
          stagedIds,
          params.activeContext,
          clientActions,
        );
        toolLogs.push(exec.log);
        responseParts.push({
          functionResponse: {
            id: call.id,
            name: call.name,
            response: { result: exec.result },
          },
        });
      }
      contents.push({ role: 'user', parts: responseParts });
      continue;
    }

    finalReply = response.text?.trim() || 'Completed inspection.';
    break;
  }

  return {
    reply: finalReply || 'Tool rounds completed. Review the executed tool outputs and staged diffs in Live Change View.',
    model,
    toolCalls: toolLogs,
    stagedPatchIds: stagedIds,
    workflowStages: deriveWorkflowStages(toolLogs, stagedIds),
    clientActions,
  };
}

/**
 * Section 7: Error Detection & Self-Repair — executes a real workspace file first,
 * captures actual stdout/stderr/exitCode, and invokes Gemini to diagnose and stage a minimal fix.
 */
export async function runAutoDebugRepair(params: {
  filePath: string;
  errorContext?: string;
}): Promise<{
  execution: ExecutionResult;
  reply: string;
  model: string;
  toolCalls: AgentToolCallLog[];
  stagedPatchIds: string[];
  workflowStages: string[];
}> {
  const execution = await executeWorkspaceFile(params.filePath);
  const repairPrompt = [
    `Execute Section 7 (Error Detection & Self-Repair) for workspace file "${params.filePath}".`,
    `Actual execution result:`,
    `- Command: ${execution.command}`,
    `- Exit Code: ${execution.exitCode ?? 'null'} (timedOut: ${execution.timedOut}, duration: ${execution.durationMs}ms)`,
    `- STDOUT:\n${execution.stdout || '(empty)'}`,
    `- STDERR:\n${execution.stderr || '(empty)'}`,
    params.errorContext ? `- Additional Error Context:\n${params.errorContext}` : '',
    execution.exitCode === 0
      ? 'The script exited with code 0. Read the file, verify whether any subtle bugs or edge-case issues exist, and report honestly without fabricating errors.'
      : 'Read the file and any related files, identify the root cause from the captured error output, and call propose_patch with a minimal, targeted fix awaiting user approval.',
  ]
    .filter(Boolean)
    .join('\n');

  const agentResult = await runGeminiAgentTurn({
    prompt: repairPrompt,
    activeContext: { activeFile: params.filePath },
  });

  return {
    execution,
    ...agentResult,
  };
}

export async function runStructuredProjectAudit(
  targetRelPath: string,
  apkSnapshot?: CompactApkAiSnapshot | null,
): Promise<ProjectAuditReport> {
  const ai = createGeminiClient();
  const model = selectedModel;

  const collectedFiles: { path: string; content: string }[] = [];
  const isApkTarget = /\.(apk|apks|xapk)$/i.test(targetRelPath) || Boolean(apkSnapshot);

  if (isApkTarget) {
    let data: Awaited<ReturnType<typeof resolveApkDataForTool>>;
    try {
      data = await resolveApkDataForTool(targetRelPath, {
        activeApk: targetRelPath,
        apkSnapshots: apkSnapshot ? [apkSnapshot] : undefined,
      });
    } catch (err) {
      throw new Error(
        `Could not inspect APK "${targetRelPath}" for audit: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    collectedFiles.push({
      path: `${data.apkPath}::AndroidManifest.xml`,
      content: formatNumberedContent(data.manifest.rawDecodedXml, 10_000),
    });
    collectedFiles.push({
      path: `${data.apkPath}::APK_METADATA.json`,
      content: JSON.stringify(
        {
          packageName: data.manifest.packageName,
          versionName: data.manifest.versionName,
          versionCode: data.manifest.versionCode,
          minSdkVersion: data.manifest.minSdkVersion,
          targetSdkVersion: data.manifest.targetSdkVersion,
          debuggable: data.manifest.debuggable,
          obfuscationDetected: data.obfuscationDetected,
          permissions: data.manifest.permissions,
          activities: data.manifest.activities,
          services: data.manifest.services,
          receivers: data.manifest.receivers,
          providers: data.manifest.providers,
          architectures: data.architectures,
          certificate: data.certificate,
        },
        null,
        2,
      ),
    });
    for (const l of data.layouts.slice(0, 5)) {
      collectedFiles.push({
        path: `${data.apkPath}::${l.layoutFile}`,
        content: formatNumberedContent(l.rawXml, 4000),
      });
    }
    const dexSummaryLines = data.dexFiles.flatMap((d) =>
      d.classes.slice(0, 60).map(
        (c) =>
          `[${d.name}] ${c.className} extends ${c.superClass} | methods: ${c.methods
            .slice(0, 10)
            .map((m) => m.name)
            .join(', ')}`,
      ),
    );
    if (dexSummaryLines.length > 0) {
      collectedFiles.push({
        path: `${data.apkPath}::DEX_CLASSES_SUMMARY.txt`,
        content: formatNumberedContent(dexSummaryLines.join('\n'), 8000),
      });
    }
    const sampleStrings = data.dexFiles.flatMap((d) => d.strings).slice(0, 200);
    if (sampleStrings.length > 0) {
      collectedFiles.push({
        path: `${data.apkPath}::DEX_STRINGS_SAMPLE.txt`,
        content: formatNumberedContent(sampleStrings.join('\n'), 5000),
      });
    }
  } else {
    // Gather real files under targetRelPath (bounded to 12 text files)
    async function gather(relPath: string, depth: number) {
      if (depth > 3 || collectedFiles.length >= 12) return;
      try {
        const dir = await listDirectory(relPath);
        for (const e of dir.entries) {
          if (collectedFiles.length >= 12) break;
          if (e.isDirectory) {
            await gather(e.path, depth + 1);
          } else if (e.mimeCategory === 'code' || e.mimeCategory === 'text') {
            try {
              const f = await readTextFile(e.path);
              if (!f.isBinary) {
                collectedFiles.push({ path: f.path, content: formatNumberedContent(f.content, 6000) });
              }
            } catch {
              // skip unreadable
            }
          }
        }
      } catch {
        const f = await readTextFile(relPath);
        if (!f.isBinary) collectedFiles.push({ path: f.path, content: formatNumberedContent(f.content, 12000) });
      }
    }
    await gather(targetRelPath, 0);
  }

  if (collectedFiles.length === 0) {
    throw new Error(`No readable source/text files or APK artifacts found under "${targetRelPath}".`);
  }

  const fileContext = collectedFiles.map((f) => `--- FILE: ${f.path} ---\n${f.content}`).join('\n\n');

  let response;
  try {
    response = await generateWithTransientRetry(() =>
      ai.models.generateContent({
        model,
        contents: `Audit the following real workspace files or decoded APK structures (with 1-based line numbers) for bugs, security issues (e.g. exported components, debuggable flags, dangerous permissions, hardcoded secrets, injection), performance bottlenecks, error handling gaps, and code quality issues. Report ONLY evidence-supported findings referencing actual lines or symbols present in the files.\n\n${fileContext}`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summary: { type: Type.STRING },
              findings: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    severity: { type: Type.STRING, enum: ['Critical', 'High', 'Medium', 'Low'] },
                    category: { type: Type.STRING },
                    filePath: { type: Type.STRING },
                    line: { type: Type.INTEGER },
                    title: { type: Type.STRING },
                    evidence: { type: Type.STRING },
                    rootCause: { type: Type.STRING },
                    recommendedFix: { type: Type.STRING },
                  },
                  required: ['severity', 'category', 'filePath', 'title', 'evidence', 'rootCause', 'recommendedFix'],
                },
              },
            },
            required: ['summary', 'findings'],
          },
        },
      }),
    );
  } catch (err) {
    throw new Error(formatGeminiApiError(err, model));
  }

  const rawJson = (response.text ?? '{}')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const parsed = JSON.parse(rawJson || '{}') as {
    summary?: string;
    findings?: Omit<AuditFinding, 'id'>[];
  };

  const report: ProjectAuditReport = {
    id: `audit_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
    targetPath: targetRelPath,
    createdAt: new Date().toISOString(),
    modelUsed: model,
    summary: parsed.summary || `Audited ${collectedFiles.length} artifact(s) under ${targetRelPath}.`,
    findings: (parsed.findings ?? []).map((f, idx) => ({
      ...f,
      id: `finding_${idx + 1}_${crypto.randomBytes(2).toString('hex')}`,
      line: typeof f.line === 'number' ? f.line : null,
    })),
    filesScanned: collectedFiles.length,
  };

  auditReports.unshift(report);
  return report;
}

export function listAuditReports(): ProjectAuditReport[] {
  return auditReports.slice(0, 20);
}

export async function getWorkspaceOverviewStats() {
  const [projectsDir, apks, checkpoints] = await Promise.all([
    listDirectory('projects'),
    listWorkspaceApks(),
    listCheckpoints(),
  ]);
  return {
    projectCount: projectsDir.entries.filter((e) => e.isDirectory).length,
    projects: projectsDir.entries.filter((e) => e.isDirectory),
    apkCount: apks.length,
    apks,
    checkpointCount: checkpoints.length,
    pendingPatches: listStagedPatches().filter((p) => p.status === 'pending').length,
    auditCount: auditReports.length,
    latestAudit: auditReports[0] ?? null,
  };
}
