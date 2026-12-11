import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  FolderGit2,
  History,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Terminal as TerminalIcon,
  Wrench,
} from 'lucide-react';
import type { CheckpointRecord, DetectedRuntime, ExecutionResult, FileEntry } from '../types/workstation';
import { api, formatBytes } from '../services/api';

interface BuildTerminalLabViewProps {
  mode: 'build' | 'terminal' | 'lab';
  activeProject: string;
  projects: FileEntry[];
  runtimes: DetectedRuntime[];
  onSelectProject: (path: string) => void;
  onOpenInCodeStudio: (path: string, studioMode?: 'editor' | 'preview') => void;
  onAskAi: (prompt: string) => void;
  onWorkspaceMutated: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export const BuildTerminalLabView: React.FC<BuildTerminalLabViewProps> = ({
  mode,
  activeProject,
  projects,
  runtimes,
  onSelectProject,
  onOpenInCodeStudio,
  onAskAi,
  onWorkspaceMutated,
  onNotify,
}) => {
  // Build Center state
  const [buildInfo, setBuildInfo] = useState<{
    projectPath: string;
    detectedStack: string[];
    runnableFiles: string[];
    canPreviewWeb: boolean;
    entryHtml: string | null;
    availableRuntimes: DetectedRuntime[];
  } | null>(null);
  const [loadingBuild, setLoadingBuild] = useState(false);
  const [executingFile, setExecutingFile] = useState<string | null>(null);
  const [execHistory, setExecHistory] = useState<ExecutionResult[]>([]);
  const [activeResult, setActiveResult] = useState<ExecutionResult | null>(null);

  // Terminal state
  const [termCwd, setTermCwd] = useState(activeProject || 'projects');
  const [termInput, setTermInput] = useState('');
  const [termRunning, setTermRunning] = useState(false);
  const [termLogs, setTermLogs] = useState<{ cwd: string; entry: ExecutionResult }[]>([]);
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);

  useEffect(() => {
    if (activeProject) {
      setTermCwd(activeProject);
    }
  }, [activeProject]);

  // Live Project Lab (Checkpoints) state
  const [checkpoints, setCheckpoints] = useState<CheckpointRecord[]>([]);
  const [loadingCheckpoints, setLoadingCheckpoints] = useState(false);
  const [cpLabel, setCpLabel] = useState('');
  const [cpDesc, setCpDesc] = useState('');
  const [creatingCp, setCreatingCp] = useState(false);
  const [confirmRollbackId, setConfirmRollbackId] = useState<string | null>(null);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [expandedCpId, setExpandedCpId] = useState<string | null>(null);

  const loadBuildInfo = useCallback(
    async (projectPath: string) => {
      setLoadingBuild(true);
      try {
        const [info, rt] = await Promise.all([api.inspectBuild(projectPath), api.getRuntimes(false)]);
        setBuildInfo(info);
        setExecHistory(rt.history);
        if (!activeResult && rt.history.length > 0) {
          setActiveResult(rt.history[0]);
        }
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Failed to inspect project build configuration', 'error');
      } finally {
        setLoadingBuild(false);
      }
    },
    [activeResult, onNotify],
  );

  const loadCheckpoints = useCallback(async () => {
    setLoadingCheckpoints(true);
    try {
      const data = await api.listCheckpoints();
      setCheckpoints(data.checkpoints);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load checkpoints', 'error');
    } finally {
      setLoadingCheckpoints(false);
    }
  }, [onNotify]);

  useEffect(() => {
    if (mode === 'build') {
      const target = activeProject || projects[0]?.path || '';
      if (target) {
        void loadBuildInfo(target);
      } else {
        setBuildInfo(null);
      }
    } else if (mode === 'lab') {
      void loadCheckpoints();
    }
  }, [mode, activeProject, projects, loadBuildInfo, loadCheckpoints]);

  const handleRunFile = async (filePath: string) => {
    setExecutingFile(filePath);
    try {
      const { result } = await api.executeFile(filePath);
      setActiveResult(result);
      setExecHistory((prev) => [result, ...prev.filter((r) => r.id !== result.id)].slice(0, 30));
      onNotify(
        result.exitCode === 0
          ? `Executed ${filePath} (Exit 0 in ${result.durationMs}ms)`
          : `Execution finished with Exit ${result.exitCode ?? 'ERR'}`,
        result.exitCode === 0 ? 'info' : 'error',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Execution failed', 'error');
    } finally {
      setExecutingFile(null);
    }
  };

  const handleRunTerminal = async (commandOverride?: string) => {
    const cmd = (commandOverride ?? termInput).trim();
    if (!cmd) return;
    setTermRunning(true);
    setCmdHistory((prev) => [cmd, ...prev.filter((c) => c !== cmd)].slice(0, 40));
    setHistoryIdx(-1);
    if (!commandOverride) setTermInput('');
    try {
      const executedCwd = termCwd;
      const { result } = await api.runTerminal(cmd, executedCwd);
      setTermLogs((prev) => [...prev, { cwd: executedCwd, entry: result }]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Terminal command rejected', 'error');
    } finally {
      setTermRunning(false);
    }
  };

  const handleCreateCheckpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    const label = cpLabel.trim();
    if (!label) {
      onNotify('Enter a checkpoint label before saving a snapshot.', 'error');
      return;
    }
    const targetProject = activeProject || projects[0]?.path || '';
    if (!targetProject) {
      onNotify('Create a project folder in File Manager before saving a checkpoint.', 'error');
      return;
    }
    setCreatingCp(true);
    try {
      await api.createCheckpoint(targetProject, label, cpDesc.trim());
      setCpLabel('');
      setCpDesc('');
      onNotify(`Saved checkpoint "${label}"`);
      await loadCheckpoints();
      onWorkspaceMutated();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create checkpoint', 'error');
    } finally {
      setCreatingCp(false);
    }
  };

  const handleRollback = async (checkpointId: string) => {
    setRollingBackId(checkpointId);
    try {
      const { checkpoint } = await api.rollbackCheckpoint(checkpointId);
      setConfirmRollbackId(null);
      onNotify(`Rolled back "${checkpoint.projectRoot}" to checkpoint "${checkpoint.label}"`);
      onWorkspaceMutated();
      await loadCheckpoints();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Rollback failed', 'error');
    } finally {
      setRollingBackId(null);
    }
  };

  // =========================================================================
  // MODE 1: BUILD CENTER
  // =========================================================================
  if (mode === 'build') {
    const detectedRuntimes = buildInfo?.availableRuntimes ?? runtimes;
    const projectOptions = projects.map((p) => p.path);
    const selectedBuildProject = activeProject || projectOptions[0] || '';

    return (
      <div className="p-6 lg:p-8 space-y-6 max-w-7xl mx-auto">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h2 className="text-xl font-semibold text-slate-100 tracking-tight">Build Center &amp; Runtime Runner</h2>
            <p className="text-sm text-slate-400 mt-1">
              Inspect project stacks and execute runnable scripts inside a confined workspace sandbox (10s timeout, 256 KB cap).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 max-w-full">
            <label htmlFor="build-project-select" className="text-xs text-slate-400">
              Project
            </label>
            <select
              id="build-project-select"
              value={selectedBuildProject}
              disabled={projectOptions.length === 0}
              onChange={(e) => {
                onSelectProject(e.target.value);
                if (e.target.value) void loadBuildInfo(e.target.value);
              }}
              className="min-w-0 max-w-full bg-slate-900 border border-slate-700 rounded-md px-3 py-1.5 text-sm text-slate-100 font-mono focus:outline-none focus:border-cyan-500 disabled:opacity-60"
            >
              {projectOptions.length === 0 ? (
                <option value="">No projects yet</option>
              ) : (
                projectOptions.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))
              )}
            </select>
            <button
              type="button"
              disabled={!selectedBuildProject}
              onClick={() => selectedBuildProject && void loadBuildInfo(selectedBuildProject)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-700 bg-slate-900 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingBuild ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left: Stack & Runnable Scripts */}
          <div className="lg:col-span-5 space-y-4">
            <div className="bg-slate-900/90 border border-slate-800 rounded-lg p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <Wrench className="w-4 h-4 text-cyan-400" />
                  Detected Project Stack
                </h3>
                {buildInfo?.canPreviewWeb && buildInfo.entryHtml && (
                  <button
                    type="button"
                    onClick={() => onOpenInCodeStudio(buildInfo.entryHtml!, 'preview')}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-cyan-400 hover:text-cyan-300"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open Live Preview
                  </button>
                )}
              </div>

              <div className="text-xs font-mono text-slate-300 bg-slate-950 border border-slate-800 rounded px-3 py-2">
                {buildInfo?.detectedStack.length
                  ? buildInfo.detectedStack.join('  ·  ')
                  : loadingBuild
                    ? 'Inspecting workspace directory...'
                    : 'No stack markers detected'}
              </div>

              <div>
                <div className="text-xs font-medium text-slate-400 uppercase tracking-wider mb-2">
                  Runnable Scripts in {activeProject}
                </div>
                {buildInfo && buildInfo.runnableFiles.length > 0 ? (
                  <div className="divide-y divide-slate-800/80 border border-slate-800 rounded-md bg-slate-950/60">
                    {buildInfo.runnableFiles.map((filePath) => (
                      <div key={filePath} className="flex items-center justify-between gap-2 px-3 py-2.5">
                        <button
                          type="button"
                          onClick={() => onOpenInCodeStudio(filePath, 'editor')}
                          className="text-xs font-mono text-slate-200 hover:text-cyan-300 truncate text-left"
                        >
                          {filePath}
                        </button>
                        <button
                          type="button"
                          disabled={executingFile === filePath}
                          onClick={() => void handleRunFile(filePath)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400 disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          <Play className="w-3 h-3 fill-current" />
                          {executingFile === filePath ? 'Running...' : 'Run'}
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-xs text-slate-500 border border-dashed border-slate-800 rounded-md p-4">
                    {selectedBuildProject
                      ? 'No directly executable .js, .ts, .py, or .sh scripts found in this project folder. Add a script in File Manager or Code Studio to run it here.'
                      : 'No workspace projects yet. Create a folder under projects/ in File Manager to inspect and run project scripts.'}
                  </div>
                )}
              </div>
            </div>

            {/* Host Runtimes Matrix */}
            <div className="bg-slate-900/90 border border-slate-800 rounded-lg p-5">
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2 mb-3">
                <Cpu className="w-4 h-4 text-cyan-400" />
                Probed Host Toolchains
              </h3>
              <div className="divide-y divide-slate-800/80 text-xs">
                {detectedRuntimes.map((rt) => (
                  <div key={rt.id} className="py-2 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-medium text-slate-200">{rt.name}</div>
                      <div className="font-mono text-slate-500 truncate">
                        {rt.available ? rt.version || rt.command : 'Not installed on host container'}
                      </div>
                    </div>
                    <span
                      className={`font-mono text-[11px] uppercase tracking-wide shrink-0 ${
                        rt.available ? 'text-emerald-400' : 'text-slate-500'
                      }`}
                    >
                      {rt.available ? 'Available' : 'Unavailable'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Right: Live Execution Console & History */}
          <div className="lg:col-span-7 space-y-4">
            <div className="bg-slate-900/90 border border-slate-800 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <TerminalIcon className="w-4 h-4 text-cyan-400" />
                  <span className="text-sm font-semibold text-slate-100">Execution Output</span>
                  {activeResult && (
                    <span
                      className={`text-xs font-mono tabular-nums ${
                        activeResult.exitCode === 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      Exit {activeResult.exitCode ?? 'ERR'} · {activeResult.durationMs}ms
                    </span>
                  )}
                </div>
                {activeResult && activeResult.exitCode !== 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      onAskAi(
                        `Analyze and propose a patch to fix the execution error in ${activeResult.filePath || activeProject}:\nCommand: ${activeResult.command}\nExit Code: ${activeResult.exitCode}\nStderr:\n${activeResult.stderr}`,
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-cyan-500/15 border border-cyan-500/40 text-xs font-medium text-cyan-300 hover:bg-cyan-500/25"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Diagnose with AI
                  </button>
                )}
              </div>

              {activeResult ? (
                <div className="p-4 space-y-3 bg-slate-950 font-mono text-xs">
                  <div className="text-slate-400 flex items-center justify-between gap-2 border-b border-slate-800/80 pb-2">
                    <span className="truncate">$ {activeResult.command}</span>
                    <span className="text-slate-500 shrink-0">{activeResult.runtime}</span>
                  </div>
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-slate-500 mb-1">STDOUT</div>
                    <pre className="text-slate-200 whitespace-pre-wrap break-words max-h-64 overflow-y-auto">
                      {activeResult.stdout || '(empty stdout)'}
                    </pre>
                  </div>
                  {activeResult.stderr && (
                    <div className="border-t border-slate-800 pt-2">
                      <div className="text-[11px] uppercase tracking-wider text-rose-400 mb-1">STDERR</div>
                      <pre className="text-rose-300 whitespace-pre-wrap break-words max-h-48 overflow-y-auto">
                        {activeResult.stderr}
                      </pre>
                    </div>
                  )}
                </div>
              ) : (
                <div className="p-8 text-center text-sm text-slate-500 bg-slate-950">
                  Run any script from the project list to inspect live stdout, stderr, exit code, and timing.
                </div>
              )}
            </div>

            <div className="bg-slate-900/90 border border-slate-800 rounded-lg p-4">
              <div className="text-xs font-semibold text-slate-300 uppercase tracking-wider mb-2.5 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-slate-400" />
                Recent Execution History
              </div>
              {execHistory.length > 0 ? (
                <div className="divide-y divide-slate-800/80 max-h-56 overflow-y-auto">
                  {execHistory.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveResult(item)}
                      className={`w-full text-left py-2 px-2 rounded flex items-center justify-between gap-3 hover:bg-slate-800/60 transition-colors ${
                        activeResult?.id === item.id ? 'bg-slate-800/80' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-mono text-slate-200 truncate">{item.filePath || item.command}</div>
                        <div className="text-[11px] text-slate-500">{item.runtime}</div>
                      </div>
                      <div className="flex items-center gap-3 font-mono text-xs tabular-nums shrink-0">
                        <span className={item.exitCode === 0 ? 'text-emerald-400' : 'text-rose-400'}>
                          Exit {item.exitCode ?? 'ERR'}
                        </span>
                        <span className="text-slate-500">{item.durationMs}ms</span>
                      </div>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500">No runs recorded in this session yet.</p>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // MODE 2: CONFINED TERMINAL
  // =========================================================================
  if (mode === 'terminal') {
    const quickCommands = ['ls -la', 'pwd', 'node -v', 'python3 --version', 'find . -maxdepth 2'];

    return (
      <div className="p-6 lg:p-8 space-y-5 max-w-6xl mx-auto">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <h2 className="text-xl font-semibold text-slate-100 tracking-tight">Workspace Terminal</h2>
            <p className="text-sm text-slate-400 mt-1">
              Allowlisted, non-interactive command execution strictly confined to <span className="font-mono text-slate-300">workspace/</span>.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 max-w-full">
            <label htmlFor="term-cwd" className="text-xs text-slate-400">
              CWD
            </label>
            <input
              id="term-cwd"
              value={termCwd}
              onChange={(e) => setTermCwd(e.target.value)}
              placeholder="projects"
              className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-xs font-mono text-slate-100 w-44 sm:w-48 max-w-full focus:outline-none focus:border-cyan-500"
            />
            {termLogs.length > 0 && (
              <button
                type="button"
                onClick={() => setTermLogs([])}
                className="px-2.5 py-1 rounded border border-slate-700 bg-slate-900 text-xs text-slate-300 hover:bg-slate-800 whitespace-nowrap"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {/* Honest platform disclosure */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-lg px-4 py-3 flex items-start gap-3 text-xs text-slate-300">
          <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <span className="font-semibold text-slate-100">Security &amp; Privilege Boundary:</span> Commands run via{' '}
            <span className="font-mono">execFile</span> without shell metacharacter chaining (<span className="font-mono">;&nbsp;|&nbsp;&amp;&amp;&nbsp;`</span>{' '}
            blocked). Android <span className="font-mono">ADB</span>, <span className="font-mono">Shizuku</span>, and{' '}
            <span className="font-mono">Root</span> bridges are <span className="font-mono text-amber-300">NOT CONNECTED</span> in this web workstation.
          </div>
        </div>

        {/* Quick Commands */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-500 mr-1">Quick run:</span>
          {quickCommands.map((qc) => (
            <button
              key={qc}
              type="button"
              onClick={() => void handleRunTerminal(qc)}
              disabled={termRunning}
              className="px-2.5 py-1 rounded border border-slate-700 bg-slate-900 text-xs font-mono text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 disabled:opacity-50"
            >
              {qc}
            </button>
          ))}
        </div>

        {/* Output Buffer */}
        <div className="bg-slate-950 border border-slate-800 rounded-lg flex flex-col min-h-[420px]">
          <div className="flex-1 p-4 font-mono text-xs space-y-4 overflow-y-auto max-h-[520px]">
            {termLogs.length === 0 ? (
              <div className="text-slate-500">
                Allowlisted binaries: ls, pwd, cat, head, tail, wc, grep, find, echo, date, uname, node, python3, sha256sum, stat.
                <br />
                Enter a command below or choose a quick command above.
              </div>
            ) : (
              termLogs.map(({ cwd, entry }) => (
                <div key={entry.id} className="space-y-1 border-b border-slate-900 pb-3 last:border-b-0">
                  <div className="flex items-center justify-between gap-2 text-cyan-400">
                    <span className="truncate">
                      workspace/{cwd || ''} $ {entry.command}
                    </span>
                    <span className={`tabular-nums shrink-0 ${entry.exitCode === 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      exit {entry.exitCode ?? 'ERR'} · {entry.durationMs}ms
                    </span>
                  </div>
                  {entry.stdout && <pre className="text-slate-200 whitespace-pre-wrap break-words">{entry.stdout}</pre>}
                  {entry.stderr && <pre className="text-rose-300 whitespace-pre-wrap break-words">{entry.stderr}</pre>}
                </div>
              ))
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleRunTerminal();
            }}
            className="border-t border-slate-800 p-3 flex items-center gap-2 bg-slate-900/60"
          >
            <span className="font-mono text-xs text-cyan-400 shrink-0">$</span>
            <input
              aria-label="Terminal command input"
              value={termInput}
              onChange={(e) => setTermInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp' && cmdHistory.length > 0) {
                  e.preventDefault();
                  const nextIdx = Math.min(cmdHistory.length - 1, historyIdx + 1);
                  setHistoryIdx(nextIdx);
                  setTermInput(cmdHistory[nextIdx]);
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  if (historyIdx <= 0) {
                    setHistoryIdx(-1);
                    setTermInput('');
                  } else {
                    const nextIdx = historyIdx - 1;
                    setHistoryIdx(nextIdx);
                    setTermInput(cmdHistory[nextIdx]);
                  }
                }
              }}
              placeholder="ls -la, node -v, python3 --version..."
              className="flex-1 bg-transparent font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={termRunning || !termInput.trim()}
              className="px-3 py-1.5 rounded bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400 disabled:opacity-50"
            >
              {termRunning ? 'Running...' : 'Run'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  // =========================================================================
  // MODE 3: LIVE PROJECT LAB & VERSIONED CHECKPOINTS
  // =========================================================================
  return (
    <div className="p-6 lg:p-8 space-y-6 max-w-6xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-100 tracking-tight">Live Project Lab &amp; Checkpoints</h2>
          <p className="text-sm text-slate-400 mt-1">
            Create immutable workspace snapshots before risky edits or AI patches, and roll back cleanly at any time.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadCheckpoints()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-700 bg-slate-900 text-xs font-medium text-slate-200 hover:bg-slate-800"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingCheckpoints ? 'animate-spin' : ''}`} />
          Reload Snapshots
        </button>
      </div>

      {/* Create Checkpoint Form */}
      <form
        onSubmit={(e) => void handleCreateCheckpoint(e)}
        className="bg-slate-900/90 border border-slate-800 rounded-lg p-5 grid grid-cols-1 md:grid-cols-12 gap-4 items-end"
      >
        <div className="md:col-span-3">
          <label htmlFor="cp-project" className="block text-xs font-medium text-slate-400 mb-1">
            Project Scope
          </label>
          <select
            id="cp-project"
            value={activeProject || projects[0]?.path || ''}
            disabled={projects.length === 0}
            onChange={(e) => onSelectProject(e.target.value)}
            className="w-full bg-slate-950 border border-slate-700 rounded-md px-3 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500 disabled:opacity-60"
          >
            {projects.length === 0 ? (
              <option value="">No projects yet</option>
            ) : (
              projects.map((p) => (
                <option key={p.path} value={p.path}>
                  {p.path}
                </option>
              ))
            )}
          </select>
        </div>
        <div className="md:col-span-3">
          <label htmlFor="cp-label" className="block text-xs font-medium text-slate-400 mb-1">
            Checkpoint Label
          </label>
          <input
            id="cp-label"
            value={cpLabel}
            onChange={(e) => setCpLabel(e.target.value)}
            placeholder="e.g., Before layout refactor"
            className="w-full bg-slate-950 border border-slate-700 rounded-md px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
          />
        </div>
        <div className="md:col-span-4">
          <label htmlFor="cp-desc" className="block text-xs font-medium text-slate-400 mb-1">
            Notes (optional)
          </label>
          <input
            id="cp-desc"
            value={cpDesc}
            onChange={(e) => setCpDesc(e.target.value)}
            placeholder="Captured baseline state before patch approval"
            className="w-full bg-slate-950 border border-slate-700 rounded-md px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
          />
        </div>
        <div className="md:col-span-2">
          <button
            type="submit"
            disabled={creatingCp}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400 disabled:opacity-50 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            {creatingCp ? 'Saving...' : 'Save Snapshot'}
          </button>
        </div>
      </form>

      {/* Checkpoint Timeline */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
            <History className="w-4 h-4 text-cyan-400" />
            Saved Checkpoints ({checkpoints.length})
          </h3>
          <span className="text-xs text-slate-500">AI patches automatically create a checkpoint prior to apply</span>
        </div>

        {checkpoints.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            No checkpoints saved yet. Create a snapshot above or apply a patch in the AI Assistant.
          </div>
        ) : (
          <div className="divide-y divide-slate-800">
            {checkpoints.map((cp) => {
              const isExpanded = expandedCpId === cp.id;
              const confirming = confirmRollbackId === cp.id;
              return (
                <div key={cp.id} className="p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <FolderGit2 className="w-4 h-4 text-cyan-400 shrink-0" />
                        <span className="text-sm font-semibold text-slate-100">{cp.label}</span>
                        <span className="text-xs font-mono text-slate-400">{cp.projectRoot}</span>
                      </div>
                      {cp.description && <p className="text-xs text-slate-400 mt-0.5">{cp.description}</p>}
                      <div className="text-[11px] font-mono text-slate-500 mt-1 tabular-nums">
                        {new Date(cp.createdAt).toLocaleString()} · {cp.files.length} files · {formatBytes(cp.totalBytes)}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setExpandedCpId(isExpanded ? null : cp.id)}
                        className="px-2.5 py-1.5 rounded border border-slate-700 bg-slate-950 text-xs text-slate-300 hover:text-slate-100"
                      >
                        {isExpanded ? 'Hide Files' : 'Inspect Files'}
                      </button>

                      {confirming ? (
                        <div className="flex items-center gap-1.5 bg-amber-500/10 border border-amber-500/40 rounded px-2.5 py-1">
                          <span className="text-xs text-amber-200">Restore now?</span>
                          <button
                            type="button"
                            disabled={rollingBackId === cp.id}
                            onClick={() => void handleRollback(cp.id)}
                            className="px-2 py-0.5 rounded bg-amber-400 text-slate-950 text-xs font-semibold hover:bg-amber-300"
                          >
                            {rollingBackId === cp.id ? 'Restoring...' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRollbackId(null)}
                            className="px-2 py-0.5 rounded text-xs text-slate-300 hover:text-white"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmRollbackId(cp.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-amber-500/40 bg-amber-500/10 text-xs font-medium text-amber-300 hover:bg-amber-500/20"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Rollback
                        </button>
                      )}
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="bg-slate-950 border border-slate-800 rounded p-3 font-mono text-xs text-slate-300 space-y-1 max-h-44 overflow-y-auto">
                      {cp.files.map((f) => (
                        <div key={f} className="flex items-center gap-2">
                          <CheckCircle2 className="w-3 h-3 text-emerald-500 shrink-0" />
                          <span className="truncate">{f}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
