import fs from 'node:fs/promises';
import path from 'node:path';
import { ensureWorkspaceInitialized, resolveSafePath, toRelativeWorkspacePath } from './workspaceFs.ts';
import type { DetectedRuntime, ExecutionResult } from '../../src/types/workstation';

export class ExecutionUnavailableError extends Error {
  readonly status = 503;

  constructor() {
    super('Workspace execution is disabled until an isolated worker is configured.');
    this.name = 'ExecutionUnavailableError';
  }
}

function blockExecutionWithoutIsolatedWorker(): never {
  throw new ExecutionUnavailableError();
}

const executionHistory: ExecutionResult[] = [];

const UNAVAILABLE_RUNTIMES: DetectedRuntime[] = [
  { id: 'nodejs', name: 'Node.js', command: 'node', languages: ['javascript'], available: false, version: null, sandboxed: false, availabilityNote: 'Disabled until an isolated worker is configured.' },
  { id: 'tsx', name: 'TypeScript (tsx)', command: 'tsx', languages: ['typescript'], available: false, version: null, sandboxed: false, availabilityNote: 'Disabled until an isolated worker is configured.' },
  { id: 'python3', name: 'Python 3', command: 'python3', languages: ['python'], available: false, version: null, sandboxed: false, availabilityNote: 'Disabled until an isolated worker is configured.' },
  { id: 'shell', name: 'POSIX Shell', command: 'sh', languages: ['bash'], available: false, version: null, sandboxed: false, availabilityNote: 'Disabled until an isolated worker is configured.' },
  { id: 'gcc', name: 'GCC (C / C++)', command: 'gcc', languages: ['c', 'cpp'], available: false, version: null, sandboxed: false, availabilityNote: 'Disabled until an isolated worker is configured.' },
  { id: 'jdk', name: 'JDK (Java / Kotlin / Gradle)', command: 'javac', languages: ['java', 'kotlin'], available: false, version: null, sandboxed: false, availabilityNote: 'Disabled until an isolated worker is configured.' },
  { id: 'rust', name: 'Rust (rustc)', command: 'rustc', languages: ['rust'], available: false, version: null, sandboxed: false, availabilityNote: 'Disabled until an isolated worker is configured.' },
  { id: 'go', name: 'Go', command: 'go', languages: ['go'], available: false, version: null, sandboxed: false, availabilityNote: 'Disabled until an isolated worker is configured.' },
];

export async function detectHostRuntimes(_forceRefresh = false): Promise<DetectedRuntime[]> {
  // Do not execute host binaries from the privileged Express process to discover capabilities.
  return UNAVAILABLE_RUNTIMES.map((runtime) => ({ ...runtime, languages: [...runtime.languages] }));
}

export function getExecutionHistory(): ExecutionResult[] {
  return executionHistory.slice(0, 30);
}

export async function executeWorkspaceFile(_relativeFilePath: string): Promise<ExecutionResult> {
  blockExecutionWithoutIsolatedWorker();
}

export async function runConfinedTerminalCommand(
  _rawCommand: string,
  _cwdRel = '',
): Promise<ExecutionResult> {
  blockExecutionWithoutIsolatedWorker();
}

export async function inspectProjectBuildCapabilities(projectRelPath: string): Promise<{
  projectPath: string;
  detectedStack: string[];
  runnableFiles: string[];
  canPreviewWeb: boolean;
  entryHtml: string | null;
  availableRuntimes: DetectedRuntime[];
}> {
  await ensureWorkspaceInitialized();
  let absDir = resolveSafePath(projectRelPath || 'projects');
  try {
    const st = await fs.stat(absDir);
    if (!st.isDirectory()) absDir = resolveSafePath('projects');
  } catch {
    absDir = resolveSafePath('projects');
  }
  const items = await fs.readdir(absDir, { withFileTypes: true });
  const names = items.map((i) => i.name);
  const detectedStack: string[] = [];
  const runnableFiles: string[] = [];
  let entryHtml: string | null = null;

  if (names.includes('index.html')) {
    detectedStack.push('Static Web (HTML/CSS/JS)');
    entryHtml = toRelativeWorkspacePath(path.join(absDir, 'index.html'));
  }
  if (names.some((n) => n.endsWith('.js') || n.endsWith('.ts'))) detectedStack.push('JavaScript / TypeScript');
  if (names.some((n) => n.endsWith('.py'))) detectedStack.push('Python 3');
  if (names.some((n) => n.endsWith('.c') || n.endsWith('.cpp') || n.endsWith('.cc'))) detectedStack.push('C / C++ (GCC)');
  if (names.some((n) => n.endsWith('.kt') || n.endsWith('.java'))) detectedStack.push('Android Kotlin / Java (Requires External Gradle SDK)');
  if (names.includes('package.json')) detectedStack.push('Node.js Package');

  for (const item of items) {
    if (!item.isDirectory() && /\.(js|mjs|ts|py|sh|c|cpp|cc)$/i.test(item.name)) {
      runnableFiles.push(toRelativeWorkspacePath(path.join(absDir, item.name)));
    }
  }

  return {
    projectPath: toRelativeWorkspacePath(absDir),
    detectedStack: detectedStack.length ? detectedStack : ['General Workspace Folder'],
    runnableFiles,
    canPreviewWeb: Boolean(entryHtml),
    entryHtml,
    availableRuntimes: await detectHostRuntimes(),
  };
}
