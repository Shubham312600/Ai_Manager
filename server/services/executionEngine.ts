import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { WORKSPACE_ROOT, ensureWorkspaceInitialized, resolveSafePath, toRelativeWorkspacePath } from './workspaceFs.ts';
import type { DetectedRuntime, ExecutionResult } from '../../src/types/workstation';

const execFileAsync = promisify(execFile);
const EXEC_TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 256 * 1024;

export class ExecutionUnavailableError extends Error {
  readonly status = 503;

  constructor() {
    super('Workspace execution is disabled until an isolated worker is configured.');
    this.name = 'ExecutionUnavailableError';
  }
}

function blockExecutionWithoutIsolatedWorker(): void {
  throw new ExecutionUnavailableError();
}

let cachedRuntimes: DetectedRuntime[] | null = null;
const executionHistory: ExecutionResult[] = [];

async function probeBinary(cmd: string, args: string[]): Promise<{ available: boolean; version: string | null }> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, { timeout: 3000 });
    const line = (stdout || stderr || '').trim().split(/\r?\n/)[0] ?? 'detected';
    return { available: true, version: line.slice(0, 80) };
  } catch {
    return { available: false, version: null };
  }
}

export async function detectHostRuntimes(forceRefresh = false): Promise<DetectedRuntime[]> {
  if (cachedRuntimes && !forceRefresh) return cachedRuntimes;

  const tsxBin = path.resolve(process.cwd(), 'node_modules/.bin/tsx');
  const [nodeProbe, tsxProbe, pyProbe, shProbe, gccProbe, javaProbe, rustProbe, goProbe] = await Promise.all([
    probeBinary('node', ['-v']),
    probeBinary(tsxBin, ['--version']),
    probeBinary('python3', ['--version']),
    probeBinary('sh', ['-c', 'echo POSIX sh']),
    probeBinary('gcc', ['--version']),
    probeBinary('javac', ['-version']),
    probeBinary('rustc', ['--version']),
    probeBinary('go', ['version']),
  ]);

  cachedRuntimes = [
    {
      id: 'nodejs',
      name: 'Node.js',
      available: nodeProbe.available,
      version: nodeProbe.version,
      command: 'node',
      languages: ['javascript'],
      sandboxed: true,
    },
    {
      id: 'tsx',
      name: 'TypeScript (tsx)',
      available: tsxProbe.available,
      version: tsxProbe.version,
      command: 'tsx',
      languages: ['typescript'],
      sandboxed: true,
    },
    {
      id: 'python3',
      name: 'Python 3',
      available: pyProbe.available,
      version: pyProbe.version,
      command: 'python3',
      languages: ['python'],
      sandboxed: true,
    },
    {
      id: 'shell',
      name: 'POSIX Shell (Confined)',
      available: shProbe.available,
      version: shProbe.version,
      command: 'sh',
      languages: ['bash'],
      sandboxed: true,
    },
    {
      id: 'gcc',
      name: 'GCC (C / C++)',
      available: gccProbe.available,
      version: gccProbe.version,
      command: 'gcc',
      languages: ['c'],
      sandboxed: true,
    },
    {
      id: 'jdk',
      name: 'JDK (Java / Kotlin / Gradle)',
      available: javaProbe.available,
      version: javaProbe.version,
      command: 'javac',
      languages: ['java', 'kotlin'],
      sandboxed: false,
    },
    {
      id: 'rust',
      name: 'Rust (rustc)',
      available: rustProbe.available,
      version: rustProbe.version,
      command: 'rustc',
      languages: ['rust'],
      sandboxed: false,
    },
    {
      id: 'go',
      name: 'Go',
      available: goProbe.available,
      version: goProbe.version,
      command: 'go',
      languages: ['go'],
      sandboxed: false,
    },
  ];

  return cachedRuntimes;
}

export function getExecutionHistory(): ExecutionResult[] {
  return executionHistory.slice(0, 30);
}

export async function executeWorkspaceFile(relativeFilePath: string): Promise<ExecutionResult> {
  blockExecutionWithoutIsolatedWorker();
  const absFile = resolveSafePath(relativeFilePath);
  const ext = path.extname(absFile).toLowerCase();
  const runtimes = await detectHostRuntimes();

  let cmd: string;
  let args: string[];
  let language: string;
  let runtimeName: string;

  let compiledTmpBin: string | null = null;
  let displayCommand = '';

  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
    cmd = 'node';
    args = [absFile];
    language = 'javascript';
    runtimeName = 'Node.js';
  } else if (ext === '.ts' || ext === '.mts') {
    const tsxBin = path.resolve(process.cwd(), 'node_modules/.bin/tsx');
    cmd = tsxBin;
    args = [absFile];
    language = 'typescript';
    runtimeName = 'TypeScript (tsx)';
  } else if (ext === '.py') {
    const pyRt = runtimes.find((r) => r.id === 'python3');
    if (!pyRt?.available) {
      throw new Error('Python 3 runtime is not available on this host.');
    }
    cmd = 'python3';
    args = ['-I', absFile];
    language = 'python';
    runtimeName = 'Python 3';
  } else if (ext === '.sh') {
    cmd = 'sh';
    args = [absFile];
    language = 'bash';
    runtimeName = 'POSIX Shell';
  } else if (ext === '.c' || ext === '.cpp' || ext === '.cc') {
    const gccRt = runtimes.find((r) => r.id === 'gcc');
    if (!gccRt?.available) {
      throw new Error('GCC compiler is not available on this host.');
    }
    compiledTmpBin = path.join(os.tmpdir(), `aimanager_bin_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`);
    const compiler = ext === '.c' ? 'gcc' : 'g++';
    language = ext === '.c' ? 'c' : 'cpp';
    runtimeName = ext === '.c' ? 'GCC (C)' : 'G++ (C++)';
    displayCommand = `${compiler} ${path.basename(absFile)} && ./a.out`;
    try {
      await execFileAsync(compiler, [absFile, '-o', compiledTmpBin], {
        cwd: path.dirname(absFile),
        timeout: EXEC_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
      });
    } catch (compileErr: unknown) {
      const ce = compileErr as { stdout?: string; stderr?: string; code?: number | string; message?: string };
      await fs.unlink(compiledTmpBin).catch(() => {});
      const compileRecord: ExecutionResult = {
        id: `run_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        language,
        runtime: runtimeName,
        filePath: toRelativeWorkspacePath(absFile),
        command: `${compiler} ${path.basename(absFile)}`,
        stdout: (ce.stdout ?? '').slice(0, 64_000),
        stderr: (ce.stderr ?? ce.message ?? 'Compilation failed').slice(0, 32_000),
        exitCode: typeof ce.code === 'number' ? ce.code : 1,
        durationMs: 0,
        timedOut: false,
        timestamp: new Date().toISOString(),
      };
      executionHistory.unshift(compileRecord);
      if (executionHistory.length > 50) executionHistory.pop();
      return compileRecord;
    }
    cmd = compiledTmpBin;
    args = [];
  } else {
    throw new Error(`Execution not supported for "${ext || 'unknown'}" files in this host environment.`);
  }

  const start = Date.now();
  let stdout = '';
  let stderr = '';
  let exitCode: number | null = 0;
  let timedOut = false;

  try {
    const res = await execFileAsync(cmd, args, {
      cwd: path.dirname(absFile),
      timeout: EXEC_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
      env: {
        PATH: process.env.PATH,
        HOME: WORKSPACE_ROOT,
        NODE_ENV: 'sandbox',
      },
    });
    stdout = res.stdout;
    stderr = res.stderr;
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number | string; killed?: boolean; signal?: string; message?: string };
    stdout = e.stdout ?? '';
    stderr = e.stderr ?? e.message ?? 'Execution failed';
    exitCode = typeof e.code === 'number' ? e.code : 1;
    timedOut = Boolean(e.killed || e.signal === 'SIGTERM');
  } finally {
    if (compiledTmpBin) {
      await fs.unlink(compiledTmpBin).catch(() => {});
    }
  }

  const record: ExecutionResult = {
    id: `run_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
    language,
    runtime: runtimeName,
    filePath: toRelativeWorkspacePath(absFile),
    command: displayCommand || `${path.basename(cmd)} ${path.basename(absFile)}`,
    stdout: stdout.slice(0, 64_000),
    stderr: stderr.slice(0, 32_000),
    exitCode,
    durationMs: Date.now() - start,
    timedOut,
    timestamp: new Date().toISOString(),
  };

  executionHistory.unshift(record);
  if (executionHistory.length > 50) executionHistory.pop();
  return record;
}

// Allowlisted safe terminal commands (never passing arbitrary user strings to shell: true)
const SAFE_TERMINAL_COMMANDS = new Set([
  'ls', 'pwd', 'cat', 'head', 'tail', 'wc', 'grep', 'find', 'echo', 'date', 'uname', 'node', 'python3', 'sha256sum', 'stat',
]);

export async function runConfinedTerminalCommand(rawCommand: string, cwdRel = ''): Promise<ExecutionResult> {
  blockExecutionWithoutIsolatedWorker();
  const trimmed = rawCommand.trim();
  if (!trimmed) throw new Error('Empty command');

  // Parse command tokens safely without invoking a raw shell
  const tokens = trimmed.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((t) => t.replace(/^["']|["']$/g, '')) ?? [];
  const bin = tokens[0];
  const args = tokens.slice(1);

  if (!bin) throw new Error('Empty command');
  if (/[;&|`$<>]/.test(trimmed)) {
    throw new Error('Shell metacharacters (;, &, |, `, $, <, >) are blocked in sandboxed terminal mode.');
  }
  if (!SAFE_TERMINAL_COMMANDS.has(bin)) {
    throw new Error(
      `Command "${bin}" is not in the sandboxed terminal allowlist (${Array.from(SAFE_TERMINAL_COMMANDS).join(', ')}). Privileged/host commands are restricted.`,
    );
  }

  const absCwd = resolveSafePath(cwdRel);
  const blockedFlagsByBin: Record<string, Set<string>> = {
    find: new Set(['-exec', '-execdir', '-ok', '-okdir', '-delete', '-fprint', '-fprintf']),
    node: new Set(['-e', '--eval', '-p', '--print', '-r', '--require', '--import']),
    python3: new Set(['-c', '-m']),
  };
  const blockedForBin = blockedFlagsByBin[bin];
  // Validate flags (including --flag=value and -e... prefix bypasses) and ensure path-like arguments stay inside WORKSPACE_ROOT
  for (const arg of args) {
    if (blockedForBin) {
      const flagHead = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
      const isBlockedShortPrefix =
        arg.startsWith('-') &&
        !arg.startsWith('--') &&
        arg.length > 2 &&
        blockedForBin.has(arg.slice(0, 2));
      if (blockedForBin.has(arg) || blockedForBin.has(flagHead) || isBlockedShortPrefix) {
        throw new Error(
          `Flag "${arg}" is disabled for "${bin}" in confined terminal mode. Run workspace scripts via Build Center instead.`,
        );
      }
    }
    if (arg.startsWith('-')) continue;
    if (arg.includes('..') || arg.startsWith('/')) {
      const testResolved = path.resolve(absCwd, arg);
      if (testResolved !== WORKSPACE_ROOT && !testResolved.startsWith(WORKSPACE_ROOT + path.sep)) {
        throw new Error(`Path argument "${arg}" escapes confined workspace root.`);
      }
    }
  }

  const start = Date.now();
  let stdout = '';
  let stderr = '';
  let exitCode: number | null = 0;
  let timedOut = false;

  try {
    const res = await execFileAsync(bin, args, {
      cwd: absCwd,
      timeout: EXEC_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
      env: { PATH: process.env.PATH, HOME: WORKSPACE_ROOT },
    });
    stdout = res.stdout;
    stderr = res.stderr;
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number | string; killed?: boolean; message?: string };
    stdout = e.stdout ?? '';
    stderr = e.stderr ?? e.message ?? 'Command failed';
    exitCode = typeof e.code === 'number' ? e.code : 1;
    timedOut = Boolean(e.killed);
  }

  const record: ExecutionResult = {
    id: `term_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
    language: 'terminal',
    runtime: 'Confined Terminal',
    filePath: toRelativeWorkspacePath(absCwd),
    command: trimmed,
    stdout: stdout.slice(0, 64_000),
    stderr: stderr.slice(0, 32_000),
    exitCode,
    durationMs: Date.now() - start,
    timedOut,
    timestamp: new Date().toISOString(),
  };
  executionHistory.unshift(record);
  return record;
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
