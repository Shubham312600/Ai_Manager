import crypto from 'node:crypto';
import { createTwoFilesPatch } from 'diff';
import { GoogleGenAI, Type, type FunctionDeclaration } from '@google/genai';
import {
  createCheckpoint,
  listCheckpoints,
  listDirectory,
  readTextFile,
  searchWorkspace,
  writeTextFile,
} from './workspaceFs';
import { executeWorkspaceFile } from './executionEngine';
import { analyzeApkFile, listWorkspaceApks } from './apkEngine';
import type {
  AgentToolCallLog,
  AuditFinding,
  GeminiModelStatus,
  ProjectAuditReport,
  StagedPatch,
} from '../../src/types/workstation';

export const REQUESTED_DEFAULT_MODEL = 'gemini-3.5-flash-lite';

export const SUPPORTED_MODEL_OPTIONS = [
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    note: 'Requested default model (fast, low-latency coding & inspection).',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen (Flash)',
    note: 'High-speed general coding and multi-step tool calling.',
  },
];

let selectedModel = REQUESTED_DEFAULT_MODEL;
const stagedPatches = new Map<string, StagedPatch>();
const auditReports: ProjectAuditReport[] = [];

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
      error: 'GEMINI_API_KEY is not set in server environment. Configure it in Settings > Secrets.',
      apiKeyConfigured: false,
      supportedAlternatives: SUPPORTED_MODEL_OPTIONS,
    };
  }

  try {
    const ai = createGeminiClient();
    await ai.models.generateContent({
      model: modelToCheck,
      contents: 'Reply with OK.',
    });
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
      error: `Model "${modelToCheck}" returned an API error and was NOT silently replaced: ${err instanceof Error ? err.message : String(err)}`,
      apiKeyConfigured: true,
      supportedAlternatives: SUPPORTED_MODEL_OPTIONS,
    };
  }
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
): Promise<{ patch: StagedPatch; checkpointId?: string }> {
  const patch = stagedPatches.get(patchId);
  if (!patch) throw new Error('Staged patch not found');

  if (action === 'reject') {
    patch.status = 'rejected';
    return { patch };
  }

  if (action === 'apply') {
    // Snapshot project before writing so rollback is always guaranteed
    const projectRoot = patch.filePath.startsWith('projects/')
      ? patch.filePath.split('/').slice(0, 2).join('/')
      : 'projects';
    const cp = await createCheckpoint(projectRoot, `Before: ${patch.title}`, `Auto-checkpoint prior to applying patch ${patch.id}`);
    await writeTextFile(patch.filePath, patch.modifiedContent);
    patch.status = 'applied';
    return { patch, checkpointId: cp.id };
  }

  // revert
  await writeTextFile(patch.filePath, patch.originalContent);
  patch.status = 'reverted';
  return { patch };
}

const AGENT_TOOLS: FunctionDeclaration[] = [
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
    description: 'Read UTF-8 contents of a file in the workspace.',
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
    description: 'Stage a proposed file edit into the isolated working copy for user diff review and manual approval. NEVER writes directly to project files.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        filePath: { type: Type.STRING, description: 'Workspace-relative path of the file to patch.' },
        title: { type: Type.STRING, description: 'Short descriptive title of the patch.' },
        explanation: { type: Type.STRING, description: 'Root cause and what this change fixes.' },
        modifiedContent: { type: Type.STRING, description: 'Complete updated content of the file.' },
      },
      required: ['filePath', 'title', 'explanation', 'modifiedContent'],
    },
  },
  {
    name: 'run_code',
    description: 'Execute a supported workspace script (.js, .ts, .py, .sh) inside the sandbox and return real stdout/stderr/exitCode.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        filePath: { type: Type.STRING, description: 'Workspace-relative script path to execute.' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'inspect_apk',
    description: 'Inspect an imported APK file in workspace/apks and return real manifest, DEX classes, and resources summary.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        apkPath: { type: Type.STRING, description: 'Workspace-relative path to the APK, e.g. "apks/fieldops_sample_v1.apk".' },
      },
      required: ['apkPath'],
    },
  },
];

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

    if (toolName === 'list_files') {
      const dir = await listDirectory(String(args.path ?? ''));
      result = { path: dir.path, entries: dir.entries.map((e) => ({ name: e.name, path: e.path, isDirectory: e.isDirectory, size: e.size })) };
      summary = `Listed ${dir.entries.length} item(s) in ${dir.path}`;
    } else if (toolName === 'read_file') {
      const file = await readTextFile(String(args.path ?? ''));
      result = { path: file.path, size: file.size, isBinary: file.isBinary, content: file.content.slice(0, 24_000) };
      summary = `Read ${file.path} (${file.size} bytes)`;
    } else if (toolName === 'search_files') {
      const matches = await searchWorkspace(String(args.query ?? ''), String(args.basePath ?? ''), true);
      result = { count: matches.length, matches: matches.slice(0, 25) };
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
      result = { patchId: patch.id, status: patch.status, addedLines: patch.addedLines, removedLines: patch.removedLines, note: 'Staged in Live Change View awaiting user approval.' };
      summary = `Staged patch for ${patch.filePath} (+${patch.addedLines}/-${patch.removedLines})`;
    } else if (toolName === 'run_code') {
      const execRes = await executeWorkspaceFile(String(args.filePath));
      result = execRes;
      summary = `Ran ${execRes.command} (exit ${execRes.exitCode}, ${execRes.durationMs}ms)`;
    } else if (toolName === 'inspect_apk') {
      const apkPath = String(args.apkPath || '');
      const target = apkPath || (await listWorkspaceApks())[0]?.path;
      if (!target) throw new Error('No APK found in workspace/apks');
      const report = await analyzeApkFile(target);
      result = {
        fileName: report.fileName,
        packageName: report.manifest.packageName,
        versionName: report.manifest.versionName,
        permissions: report.manifest.permissions,
        activities: report.manifest.activities,
        dexClasses: report.dexFiles.flatMap((d) => d.classes.map((c) => ({ className: c.className, methods: c.methods.map((m) => m.name) }))),
        layouts: report.layouts.map((l) => l.layoutFile),
      };
      summary = `Inspected APK ${report.fileName} (${report.manifest.packageName})`;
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

export async function runGeminiAgentTurn(params: {
  prompt: string;
  history?: { role: 'user' | 'assistant'; content: string }[];
  activeContext?: { activeFile?: string; activeProject?: string; activeApk?: string };
}): Promise<{
  reply: string;
  model: string;
  toolCalls: AgentToolCallLog[];
  stagedPatchIds: string[];
}> {
  const ai = createGeminiClient();
  const model = selectedModel;
  const toolLogs: AgentToolCallLog[] = [];
  const stagedIds: string[] = [];

  const systemInstruction = [
    'You are the AI Manager Autonomous Coding Agent operating inside a real developer workstation.',
    'STRICT RULES:',
    '1. Always inspect real workspace files using tools before making claims about code or APKs.',
    '2. Never invent file contents, build outputs, or decompiled code. Distinguish reconstructed DEX/Smali from original source.',
    '3. To edit any file, ALWAYS call propose_patch so the change is staged in an isolated working copy with a diff for user approval.',
    '4. Never claim a bug is fixed until run_code verifies the behavior or you clearly note the patch is staged awaiting user approval.',
    params.activeContext?.activeFile ? `Active open file: ${params.activeContext.activeFile}` : '',
    params.activeContext?.activeProject ? `Active project folder: ${params.activeContext.activeProject}` : '',
    params.activeContext?.activeApk ? `Active APK: ${params.activeContext.activeApk}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const contents: Array<Record<string, unknown>> = [];
  for (const h of (params.history ?? []).slice(-8)) {
    contents.push({
      role: h.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: h.content }],
    });
  }
  contents.push({ role: 'user', parts: [{ text: params.prompt }] });

  // Bounded agent loop (max 5 tool rounds — never infinite!)
  let finalReply = '';
  for (let turn = 0; turn < 5; turn++) {
    const response = await ai.models.generateContent({
      model,
      contents: contents as unknown as string,
      config: {
        systemInstruction,
        tools: [{ functionDeclarations: AGENT_TOOLS }],
      },
    });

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
    reply: finalReply || 'Tool calls finished. Review the tool results and staged diffs in Live Change View.',
    model,
    toolCalls: toolLogs,
    stagedPatchIds: stagedIds,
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
              collectedFiles.push({ path: f.path, content: f.content.slice(0, 6000) });
            }
          } catch {
            // skip unreadable
          }
        }
      }
    } catch {
      const f = await readTextFile(relPath);
      if (!f.isBinary) collectedFiles.push({ path: f.path, content: f.content.slice(0, 12000) });
    }
  }
  await gather(targetRelPath, 0);

  if (collectedFiles.length === 0) {
    throw new Error(`No readable source/text files found under "${targetRelPath}".`);
  }

  const fileContext = collectedFiles
    .map((f) => `--- FILE: ${f.path} ---\n${f.content}`)
    .join('\n\n');

  const response = await ai.models.generateContent({
    model,
    contents: `Audit the following real workspace files for bugs, security issues, performance bottlenecks, error handling gaps, and code quality issues. Report ONLY evidence-supported findings referencing actual lines or symbols present in the files.\n\n${fileContext}`,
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
  });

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
