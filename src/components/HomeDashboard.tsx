import React from 'react';
import {
  ArrowRight,
  Cpu,
  FileCode2,
  FolderOpen,
  HardDrive,
  History,
  Package,
  Play,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type {
  DestinationId,
  DetectedRuntime,
  ExecutionResult,
  FileEntry,
  ProjectAuditReport,
  StorageBreakdown,
} from '../types/workstation';
import { formatBytes } from '../services/api';

interface HomeDashboardProps {
  loading: boolean;
  backendOffline?: boolean;
  overview: {
    stats: {
      projectCount: number;
      projects: FileEntry[];
      apkCount: number;
      apks: { path: string; name: string; size: number; modifiedAt: string }[];
      checkpointCount: number;
      pendingPatches: number;
      auditCount: number;
      latestAudit: ProjectAuditReport | null;
    };
    storage: StorageBreakdown;
    runtimes: DetectedRuntime[];
    executionHistory: ExecutionResult[];
    activeModel: string;
    apiKeyConfigured: boolean;
  } | null;
  onNavigate: (dest: DestinationId) => void;
  onOpenProject: (projectPath: string) => void;
  onInspectApk: (apkPath: string) => void;
  onRetryBackend?: () => void;
}

export const HomeDashboard: React.FC<HomeDashboardProps> = ({
  loading,
  backendOffline = false,
  overview,
  onNavigate,
  onOpenProject,
  onInspectApk,
  onRetryBackend,
}) => {
  if (loading && !overview) {
    return (
      <div className="p-6 lg:p-8 space-y-6 animate-pulse">
        <div className="h-8 w-64 bg-slate-800/70 rounded" />
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-24 bg-panel border border-slate-800/80 rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  const stats = overview?.stats;
  const storage = overview?.storage;
  const runtimes = overview?.runtimes ?? [];
  const availableRuntimes = runtimes.filter((r) => r.available);

  return (
    <div className="p-6 lg:p-8 max-w-[1440px] mx-auto space-y-8">
      {/* Header Row */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-800/80 pb-6">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-cyan-400">Workstation Overview</p>
          <h1 className="text-2xl lg:text-3xl font-bold tracking-tight text-slate-50">
            AI Manager Workspace
          </h1>
          <p className="text-sm text-slate-400 max-w-2xl">
            Manage confined workspace files, inspect binary APKs with Tap-to-Code layout tracing, run sandboxed scripts, and review Gemini patches before applying changes.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('apk-explorer')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-cyan-500 text-slate-950 font-semibold text-sm hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0"
          >
            <Package className="w-4 h-4" />
            Open APK Explorer
          </button>
          <button
            type="button"
            onClick={() => onNavigate('code')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-elevated border border-slate-700/70 text-slate-100 font-medium text-sm hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <FileCode2 className="w-4 h-4" />
            Code Studio
          </button>
        </div>
      </div>

      {/* On-Device Standalone Mode Banner */}
      {backendOffline && (
        <section
          role="region"
          aria-label="On-Device Mode status"
          className="bg-cyan-950/30 border border-cyan-500/35 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3 min-w-0">
            <Server className="w-5 h-5 text-cyan-400 shrink-0 mt-0.5" />
            <div className="space-y-1 min-w-0">
              <h2 className="text-sm font-semibold text-slate-100">On-Device Standalone Mode Active</h2>
              <p className="text-xs text-slate-300 leading-relaxed">
                File Manager, Code Studio, Live Preview, Archive Manager, APK Inspector, Checkpoints, and Terminal run locally on this device. Connect a deployed public backend URL in Settings only if you need server-side Gemini AI or host Python/Node/GCC runtimes.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400 transition-colors whitespace-nowrap"
            >
              <Server className="w-3.5 h-3.5" />
              Server Settings
            </button>
            {onRetryBackend && (
              <button
                type="button"
                onClick={onRetryBackend}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 bg-slate-950/60 text-xs font-medium text-slate-200 hover:bg-slate-900 transition-colors whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </button>
            )}
          </div>
        </section>
      )}

      {/* Primary KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-panel border border-slate-800/90 rounded-xl p-5 space-y-1.5">
          <p className="text-xs text-slate-400">Workspace Projects</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-slate-50">{stats?.projectCount ?? 0}</p>
          <p className="text-xs text-slate-500 font-mono tabular-nums">
            {storage?.fileCount ?? 0} files · {formatBytes(storage?.totalBytes ?? 0)}
          </p>
        </div>
        <div className="bg-panel border border-slate-800/90 rounded-xl p-5 space-y-1.5">
          <p className="text-xs text-slate-400">Imported APKs</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-slate-50">{stats?.apkCount ?? 0}</p>
          <p className="text-xs text-slate-500">Binary AXML, ARSC &amp; DEX ready</p>
        </div>
        <div className="bg-panel border border-slate-800/90 rounded-xl p-5 space-y-1.5">
          <p className="text-xs text-slate-400">Active Host Runtimes</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-emerald-400">
            {availableRuntimes.length} / {runtimes.length}
          </p>
          <p className="text-xs text-slate-500 truncate">
            {availableRuntimes.map((r) => r.name).join(' · ') || 'Probing...'}
          </p>
        </div>
        <div className="bg-panel border border-slate-800/90 rounded-xl p-5 space-y-1.5">
          <p className="text-xs text-slate-400">Pending AI Patches</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-cyan-400">{stats?.pendingPatches ?? 0}</p>
          <p className="text-xs text-slate-500 font-mono tabular-nums">
            {stats?.checkpointCount ?? 0} saved checkpoints
          </p>
        </div>
      </div>

      {/* Main 2-Column Content Split */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left 2 Columns: Projects & APKs */}
        <div className="lg:col-span-2 space-y-6">
          {/* Active Projects Table */}
          <section className="bg-panel border border-slate-800/90 rounded-xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800/80">
              <div className="flex items-center gap-2.5">
                <FolderOpen className="w-4 h-4 text-cyan-400" />
                <h2 className="text-sm font-semibold text-slate-100">Workspace Projects</h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('files')}
                className="text-xs text-cyan-400 hover:text-cyan-300 inline-flex items-center gap-1 whitespace-nowrap"
              >
                Open File Manager
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="divide-y divide-slate-800/70">
              {(stats?.projects ?? []).length === 0 ? (
                <div className="p-6 text-sm text-slate-400">
                  No projects found yet. Create a folder under <span className="font-mono">projects/</span> in File Manager.
                </div>
              ) : (
                (stats?.projects ?? []).map((proj) => (
                  <div
                    key={proj.path}
                    className="flex items-center justify-between px-5 py-3.5 hover:bg-elevated/60 transition-colors"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-100 truncate">{proj.name}</p>
                      <p className="text-xs text-slate-500 font-mono truncate">
                        {proj.path} · Modified {new Date(proj.modifiedAt).toLocaleString()}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenProject(proj.path)}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium bg-elevated border border-slate-700/70 text-slate-200 hover:border-cyan-500/50 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
                    >
                      Open in Studio
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Imported APKs Table */}
          <section className="bg-panel border border-slate-800/90 rounded-xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800/80">
              <div className="flex items-center gap-2.5">
                <Package className="w-4 h-4 text-cyan-400" />
                <h2 className="text-sm font-semibold text-slate-100">Imported Android APKs</h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('apk-workshop')}
                className="text-xs text-cyan-400 hover:text-cyan-300 inline-flex items-center gap-1 whitespace-nowrap"
              >
                APK Workshop
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="divide-y divide-slate-800/70">
              {(stats?.apks ?? []).length === 0 ? (
                <div className="p-6 text-sm text-slate-400">
                  No APKs imported yet. Open <strong>APK Workshop</strong> to upload and inspect an Android <span className="font-mono">.apk</span> package.
                </div>
              ) : (
                (stats?.apks ?? []).map((apk) => (
                  <div
                    key={apk.path}
                    className="flex items-center justify-between px-5 py-3.5 hover:bg-elevated/60 transition-colors"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-100 truncate">{apk.name}</p>
                      <p className="text-xs text-slate-500 font-mono tabular-nums">
                        {formatBytes(apk.size)} · {apk.path}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onInspectApk(apk.path)}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium bg-cyan-500/15 border border-cyan-500/40 text-cyan-300 hover:bg-cyan-500/25 transition-colors whitespace-nowrap shrink-0"
                    >
                      Inspect &amp; Trace
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Recent Sandboxed Executions */}
          <section className="bg-panel border border-slate-800/90 rounded-xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800/80">
              <div className="flex items-center gap-2.5">
                <Play className="w-4 h-4 text-cyan-400" />
                <h2 className="text-sm font-semibold text-slate-100">Recent Executions</h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('build')}
                className="text-xs text-cyan-400 hover:text-cyan-300 inline-flex items-center gap-1 whitespace-nowrap"
              >
                Build Center
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
            {(overview?.executionHistory ?? []).length === 0 ? (
              <div className="p-5 text-sm text-slate-400">
                No scripts executed yet. Create or upload a script in your workspace and run it from Build Center or Code Studio.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/70">
                {(overview?.executionHistory ?? []).map((run) => (
                  <div key={run.id} className="px-5 py-3 flex items-center justify-between gap-4 text-xs">
                    <div className="min-w-0">
                      <p className="font-mono text-slate-200 truncate">{run.command}</p>
                      <p className="text-slate-500">
                        {run.runtime} · {run.durationMs}ms · {new Date(run.timestamp).toLocaleTimeString()}
                      </p>
                    </div>
                    <span
                      className={`font-mono font-medium shrink-0 ${
                        run.exitCode === 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      Exit {run.exitCode ?? '?'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Right Column: Gemini Model Status, Storage & Quick Actions */}
        <div className="space-y-6">
          <section className="bg-panel border border-slate-800/90 rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2.5">
              <Sparkles className="w-4 h-4 text-cyan-400" />
              <h2 className="text-sm font-semibold text-slate-100">Gemini Coding Agent</h2>
            </div>
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Configured Model</span>
                <span className="font-mono text-cyan-300">{overview?.activeModel ?? 'gemini-3.5-flash-lite'}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Server API Key</span>
                <span className={overview?.apiKeyConfigured ? 'text-emerald-400 font-medium' : 'text-amber-400 font-medium'}>
                  {overview?.apiKeyConfigured ? 'Configured' : 'Not Set'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Write Policy</span>
                <span className="text-slate-300">Isolated Copy + Manual Approval</span>
              </div>
            </div>
            <div className="pt-2 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => onNavigate('ai')}
                className="w-full py-2 px-3 rounded-lg bg-elevated border border-slate-700/80 text-xs font-medium text-slate-100 hover:border-cyan-500/50 transition-colors"
              >
                Open AI Agent &amp; Project Auditor
              </button>
              <button
                type="button"
                onClick={() => onNavigate('lab')}
                className="w-full py-2 px-3 rounded-lg bg-transparent border border-slate-800 text-xs font-medium text-slate-300 hover:bg-elevated transition-colors inline-flex items-center justify-center gap-1.5"
              >
                <History className="w-3.5 h-3.5" />
                Live Project Lab &amp; Checkpoints
              </button>
            </div>
          </section>

          <section className="bg-panel border border-slate-800/90 rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2.5">
              <HardDrive className="w-4 h-4 text-cyan-400" />
              <h2 className="text-sm font-semibold text-slate-100">Workspace Storage</h2>
            </div>
            <div className="space-y-2.5">
              {(storage?.categories ?? []).slice(0, 5).map((cat) => {
                const pct = storage?.totalBytes ? Math.max(4, Math.round((cat.bytes / storage.totalBytes) * 100)) : 0;
                return (
                  <div key={cat.label} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-300">{cat.label}</span>
                      <span className="font-mono tabular-nums text-slate-400">
                        {formatBytes(cat.bytes)} · {cat.count}
                      </span>
                    </div>
                    <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                      <div className="h-full bg-cyan-500/80 rounded-full" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="bg-panel border border-slate-800/90 rounded-xl p-5 space-y-3">
            <div className="flex items-center gap-2.5">
              <Cpu className="w-4 h-4 text-cyan-400" />
              <h2 className="text-sm font-semibold text-slate-100">Detected Host Toolchains</h2>
            </div>
            <div className="divide-y divide-slate-800/70">
              {runtimes.slice(0, 6).map((rt) => (
                <div key={rt.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                  <span className="text-slate-200">{rt.name}</span>
                  <span className={`font-mono ${rt.available ? 'text-emerald-400' : 'text-slate-500'}`}>
                    {rt.available ? (rt.version?.split(' ').slice(0, 2).join(' ') || 'Available') : 'Unavailable'}
                  </span>
                </div>
              ))}
            </div>
            <div className="pt-1 flex items-center gap-2 text-xs text-slate-500">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>Confined workspace sandbox active.</span>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
