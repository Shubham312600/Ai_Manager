import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  FolderGit2,
  History,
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
  const [execHistory, setExecHistory] = useState<ExecutionResult[]>([]);
  const [activeResult, setActiveResult] = useState<ExecutionResult | null>(null);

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
        setActiveResult((prev) => prev ?? (rt.history.length > 0 ? rt.history[0] : null));
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Failed to inspect project build configuration', 'error');
      } finally {
        setLoadingBuild(false);
      }
    },
    [onNotify],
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
            <h2 className="text-xl font-semibold text-slate-100 tracking-tight">Build Center &amp; Runtime Status</h2>
            <p className="text-sm text-slate-400 mt-1">
              Inspect project stacks and script files. Execution is disabled until an isolated worker is configured.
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
                  Detected Script Files in {selectedBuildProject || 'workspace'}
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
                        <span
                          aria-label="Script execution unavailable"
                          title="Execution is disabled until an isolated worker is configured"
                          className="text-[11px] text-slate-500 whitespace-nowrap shrink-0"
                        >
                          Execution unavailable
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-xs text-slate-500 border border-dashed border-slate-800 rounded-md p-4">
                    {selectedBuildProject
                      ? 'No .js, .ts, .py, or .sh script files found in this project folder.'
                      : 'No workspace projects yet. Create a folder under projects/ in File Manager to inspect project files.'}
                  </div>
                )}
              </div>
            </div>

            {/* Host Runtimes Matrix */}
            <div className="bg-slate-900/90 border border-slate-800 rounded-lg p-5">
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2 mb-3">
                <Cpu className="w-4 h-4 text-cyan-400" />
Execution Runtime Status
              </h3>
              <div className="divide-y divide-slate-800/80 text-xs">
                {detectedRuntimes.map((rt) => (
                  <div key={rt.id} className="py-2 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-medium text-slate-200">{rt.name}</div>
                      <div className="font-mono text-slate-500 truncate">
                        {rt.available ? rt.version || rt.command : rt.availabilityNote || 'Not verified for isolated execution'}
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
                Previous Execution Records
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
                <p className="text-xs text-slate-500">No previous execution records.</p>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // MODE 2: TERMINAL AVAILABILITY
  // =========================================================================
  if (mode === 'terminal') {
    return (
      <div className="p-6 lg:p-8 space-y-5 max-w-6xl mx-auto">
        <div className="border-b border-slate-800 pb-4">
          <h2 className="text-xl font-semibold text-slate-100 tracking-tight">Workspace Terminal</h2>
          <p className="text-sm text-slate-400 mt-1">
            Command execution is unavailable until a secure isolated worker is configured.
          </p>
        </div>

        <div role="status" className="bg-slate-900/90 border border-amber-500/30 rounded-lg px-4 py-4 flex items-start gap-3 text-sm text-slate-300">
          <ShieldAlert className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold text-slate-100">Execution disabled</div>
            <p className="text-xs text-slate-400 mt-1">
              Commands are not accepted or run. This application has no isolated worker configured for terminal execution.
            </p>
          </div>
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
