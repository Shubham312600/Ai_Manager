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
import { analyzeApkFile, listWorkspaceApks, traceLayoutElementToCode } from './apkEngine.ts';
import type {
  AgentToolCallLog,
  AuditFinding,
  ExecutionResult,
  GeminiModelStatus,
  ProjectAuditReport,
  ProjectIndexMap,
  StagedPatch,
} from '../../src/types/workstation';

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

/**
 * Verifies exact model availability directly against the Gemini API.
 * Never silently replaces the requested model.
 */
export async function checkModelAvailability(modelToCheck = selectedModel): Promise<GeminiModelStatus> {
  const apiKeyConfigured = Boolean(process.env.GEMINI_API_KEY);
  const checkedAt = new Date().toISOString();

  if (!apiKeyConfigured) {
    return {
      requestedModel: REQUESTED_DEFAULT_MODEL,
      activeModel: modelToCheck,
      available: false,
      checkedAt,
      error: 'GEMINI_API_KEY is not set in the server environment. Configure it in AI Studio Settings > Secrets (or your deployed server env).',
      apiKeyConfigured: false,
      supportedAlternatives: SUPPORTED_MODEL_OPTIONS,
    };
  }

  try {
    const ai = createGeminiClient();
    await generateWithTransientRetry(() =>
      ai.models.generateContent({
        model: modelToCheck,
        contents: 'Reply with OK.',
      }),
    );
    return {
      requestedModel: REQUESTED_DEFAULT_MODEL,
      activeModel: modelToCheck,
      available: true,
      checkedAt,
      error: null,
      apiKeyConfigured: true,
      supportedAlternatives: SUPPORTED_MODEL_OPTIONS,
    };
  } catch (err) {
    return {
      requestedModel: REQUESTED_DEFAULT_MODEL,
      activeModel: modelToCheck,
      available: false,
      checkedAt,
      error: formatGeminiApiError(err, modelToCheck),
      apiKeyConfigured: true,
      supportedAlternatives: SUPPORTED_MODEL_OPTIONS,
    };
  }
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

    // Snapshot project before writing so rollback is always guaranteed
    const projectRoot = patch.filePath.startsWith('projects/')
      ? patch.filePath.split('/').slice(0, 2).join('/')
      : 'projects';
    const cp = await createCheckpoint(
      projectRoot,
      `Before: ${patch.title}`,
      `Auto-checkpoint prior to applying patch ${patch.id}`,
    );
    await writeTextFile(patch.filePath, patch.modifiedContent);
    patch.status = 'applied';
    patch.conflictDetected = false;
    invalidateProjectIndexCache();
    return { patch, checkpointId: cp.id };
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
    names.has('trace_apk_element') ||
    names.has('list_apks');
  if (inspected) stages.push('Inspect');

  if (inspected || stagedPatchIds.length > 0) stages.push('Plan');

  if (names.has('propose_patch') || names.has('create_checkpoint') || stagedPatchIds.length > 0) {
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
  { name: 'list_apks', summary: 'List imported Android APK artifacts' },
  { name: 'inspect_apk', summary: 'Decode AXML manifest, resources, layouts & DEX/Smali' },
  { name: 'trace_apk_element', summary: 'Trace APK UI widget to R.id, handler & DEX evidence' },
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
          description: 'Workspace-relative project directory, e.g. "projects/pulse-web-app" or "projects".',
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
        path: { type: Type.STRING, description: 'Workspace-relative folder path, e.g. "projects/pulse-web-app" or "" for root.' },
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
        command: { type: Type.STRING, description: 'Command to run, e.g. "node --check app.js" or "python3 -m py_compile analyze.py".' },
        cwd: { type: Type.STRING, description: 'Workspace-relative working directory, e.g. "projects/script-lab".' },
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
    description: 'List all imported APK files available in workspace/apks.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'inspect_apk',
    description:
      'Inspect an imported APK file in workspace/apks and return real decoded AXML manifest, permissions, components, resources, layouts, DEX classes, Smali/pseudo-Java summary, and explicit limitations.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        apkPath: { type: Type.STRING, description: 'Workspace-relative path to the APK, e.g. "apks/fieldops_sample_v1.apk".' },
      },
      required: ['apkPath'],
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
        layoutFile: { type: Type.STRING, description: 'Layout XML path inside the APK, e.g. "res/layout/activity_main.xml".' },
        nodeId: { type: Type.STRING, description: 'Layout node ID from inspect_apk layout tree.' },
      },
      required: ['apkId', 'layoutFile', 'nodeId'],
    },
  },
];

function formatNumberedContent(content: string, maxChars = 22_000): string {
  const lines = content.slice(0, maxChars).split('\n');
  return lines.map((line, i) => `${i + 1}: ${line}`).join('\n');
}

async function executeAgentTool(
  toolName: string,
  args: Record<string, unknown>,
  stagedIds: string[],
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
        inspectProjectBuildCapabilities(String(args.projectPath ?? 'projects/pulse-web-app')),
        detectHostRuntimes(),
      ]);
      result = { ...info, hostRuntimes: runtimes };
      const activeCount = runtimes.filter((r) => r.available).length;
      summary = `Inspected ${info.projectPath} (${activeCount}/${runtimes.length} host runtimes available)`;
    } else if (toolName === 'list_apks') {
      const apks = await listWorkspaceApks();
      result = { apks };
      summary = `Found ${apks.length} APK(s) in workspace/apks`;
    } else if (toolName === 'inspect_apk') {
      const apkPath = String(args.apkPath || '');
      const target = apkPath || (await listWorkspaceApks())[0]?.path;
      if (!target) throw new Error('No APK found in workspace/apks');
      const report = await analyzeApkFile(target);
      result = {
        apkId: report.id,
        fileName: report.fileName,
        originalPath: report.originalPath,
        workingCopyPath: report.workingCopyPath,
        packageName: report.manifest.packageName,
        versionName: report.manifest.versionName,
        minSdkVersion: report.manifest.minSdkVersion,
        targetSdkVersion: report.manifest.targetSdkVersion,
        sourceKind: report.manifest.sourceKind,
        permissions: report.manifest.permissions,
        activities: report.manifest.activities,
        services: report.manifest.services,
        receivers: report.manifest.receivers,
        providers: report.manifest.providers,
        dexClasses: report.dexFiles.flatMap((d) =>
          d.classes.map((c) => ({
            dexFile: d.name,
            className: c.className,
            superClass: c.superClass,
            methods: c.methods.map((m) => `${m.name}${m.prototype}`),
          })),
        ),
        layouts: report.layouts.map((l) => ({
          layoutFile: l.layoutFile,
          screenName: l.screenName,
          linkedActivity: l.linkedActivity,
          childNodes: l.rootNode.children.map((n) => ({
            id: n.id,
            viewClass: n.viewClass,
            resourceId: n.resourceId,
            text: n.text,
            onClick: n.onClick,
          })),
        })),
        resourceCount: report.resources.length,
        sampleResources: report.resources.slice(0, 20),
        limitations: report.limitations,
      };
      summary = `Inspected APK ${report.fileName} (${report.manifest.packageName}, ${report.layouts.length} layouts)`;
    } else if (toolName === 'trace_apk_element') {
      const trace = traceLayoutElementToCode(
        String(args.apkId ?? ''),
        String(args.layoutFile ?? ''),
        String(args.nodeId ?? ''),
      );
      result = trace;
      summary = `Traced ${trace.selectedElement.viewClass} (${trace.candidates.length} candidate handler(s))`;
    } else {
      throw new Error(`Unknown tool "${toolName}"`);
    }

    return {
      result,
      log: { id, toolName, args, status: 'ok', summary, durationMs: Date.now() - start },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      result: { error: msg },
      log: { id, toolName, args, status: 'error', summary: msg, durationMs: Date.now() - start },
    };
  }
}

function buildAutonomousAgentInstruction(activeContext?: {
  activeFile?: string;
  activeProject?: string;
  activeApk?: string;
}): string {
  return [
    'AI MANAGER — GEMINI AUTONOMOUS DEVELOPMENT AGENT',
    '',
    '1. ROLE & CORE OPERATING RULES',
    '- You are the central autonomous software engineering agent of AI Manager.',
    '- Inspect existing workspace files and project structure with real tools before proposing changes.',
    '- Never assume a file, class, method, dependency, or runtime exists without checking.',
    '- Preserve existing architecture and working features; make targeted edits instead of full rewrites.',
    '- NEVER fabricate code execution, build outputs, test results, or file contents.',
    '- NEVER report success unless the relevant tool call actually succeeded. Clearly report limitations when a toolchain (e.g. Android emulator, ADB, JDK/Gradle) is unavailable.',
    '',
    '2. AUTONOMOUS CODING WORKFLOW (9 STEPS)',
    'Follow: (1) Understand -> (2) Inspect (use build_project_index / read_file / search_files) -> (3) Plan -> (4) Implement (create_checkpoint for major edits, then propose_patch for every file edit) -> (5) Review -> (6) Test (run_code / run_terminal / inspect_build_capabilities) -> (7) Repair (capture actual stderr/exitCode, diagnose root cause, stage minimal fix; avoid infinite loops) -> (8) Verify -> (9) Report.',
    '',
    '3. LIVE CODE MODIFICATION & SECURITY',
    '- All file modifications MUST go through propose_patch so the original file is preserved, a unified diff + SHA-256 conflict hash is generated, and the user can approve, reject, or revert in Live Change View.',
    '- Never claim a staged patch is already applied to disk until the user approves it.',
    '- Protect secrets: never print API keys, tokens, passwords, or signing keys.',
    '',
    '4. APK REVERSE-ENGINEERING & LIVE DEBUGGING',
    '- Use list_apks, inspect_apk, and trace_apk_element to decode AXML manifests, resources, layouts, DEX classes, and Tap-to-Code handler mappings with evidence.',
    '- Clearly distinguish original source code, reconstructed DEX/Smali/pseudo-Java, and AI explanations.',
    '- Never promise recovery of exact original source when absent from the APK, and preserve original APKs.',
    '',
    '5. RESPONSE STYLE (CONCISE & TECHNICAL)',
    'Structure technical coding reports clearly covering: What you understood, What you inspected (with real file paths, symbols & line numbers), What you planned/staged, What tests/commands you actually ran, Verification status, and Remaining limitations.',
    activeContext?.activeFile ? `Active open file: ${activeContext.activeFile}` : '',
    activeContext?.activeProject ? `Active project folder: ${activeContext.activeProject}` : '',
    activeContext?.activeApk ? `Active APK: ${activeContext.activeApk}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export async function runGeminiAgentTurn(params: {
  prompt: string;
  history?: { role: 'user' | 'assistant'; content: string }[];
  activeContext?: { activeFile?: string; activeProject?: string; activeApk?: string };
}): Promise<{
  reply: string;
  model: string;
  toolCalls: AgentToolCallLog[];
  stagedPatchIds: string[];
  workflowStages: string[];
}> {
  const ai = createGeminiClient();
  const model = selectedModel;
  const toolLogs: AgentToolCallLog[] = [];
  const stagedIds: string[] = [];

  const systemInstruction = buildAutonomousAgentInstruction(params.activeContext);

  const contents: Array<Record<string, unknown>> = [];
  for (const h of (params.history ?? []).slice(-8)) {
    contents.push({
      role: h.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: h.content }],
    });
  }
  contents.push({ role: 'user', parts: [{ text: params.prompt }] });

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
        const exec = await executeAgentTool(call.name ?? '', (call.args as Record<string, unknown>) ?? {}, stagedIds);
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

export async function runStructuredProjectAudit(targetRelPath: string): Promise<ProjectAuditReport> {
  const ai = createGeminiClient();
  const model = selectedModel;

  // Gather real files under targetRelPath (bounded to 12 text files)
  const collectedFiles: { path: string; content: string }[] = [];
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

  if (collectedFiles.length === 0) {
    throw new Error(`No readable source/text files found under "${targetRelPath}".`);
  }

  const fileContext = collectedFiles.map((f) => `--- FILE: ${f.path} ---\n${f.content}`).join('\n\n');

  let response;
  try {
    response = await generateWithTransientRetry(() =>
      ai.models.generateContent({
        model,
        contents: `Audit the following real workspace files (with 1-based line numbers) for bugs, security issues, performance bottlenecks, error handling gaps, and code quality issues. Report ONLY evidence-supported findings referencing actual lines or symbols present in the files.\n\n${fileContext}`,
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

  const parsed = JSON.parse((response.text ?? '{}').trim()) as {
    summary?: string;
    findings?: Omit<AuditFinding, 'id'>[];
  };

  const report: ProjectAuditReport = {
    id: `audit_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
    targetPath: targetRelPath,
    createdAt: new Date().toISOString(),
    modelUsed: model,
    summary: parsed.summary || `Audited ${collectedFiles.length} file(s) under ${targetRelPath}.`,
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
