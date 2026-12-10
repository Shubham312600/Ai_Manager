import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  GitPullRequestDraft,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AgentMessage,
  GeminiModelStatus,
  ProjectAuditReport,
  StagedPatch,
} from '../types/workstation';
import { api } from '../services/api';

interface AiAgentViewProps {
  initialPrompt: string | null;
  activeFile: string | null;
  activeProject: string;
  onPatchApplied: () => void;
  onAuditCompleted: (report: ProjectAuditReport) => void;
  onModelChanged?: (model: string) => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export const AiAgentView: React.FC<AiAgentViewProps> = ({
  initialPrompt,
  activeFile,
  activeProject,
  onPatchApplied,
  onAuditCompleted,
  onModelChanged,
  onNotify,
}) => {
  const [subTab, setSubTab] = useState<'agent' | 'changes' | 'audit'>('agent');
  const [modelStatus, setModelStatus] = useState<GeminiModelStatus | null>(null);
  const [checkingModel, setCheckingModel] = useState(false);

  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);

  const [patches, setPatches] = useState<StagedPatch[]>([]);
  const [selectedPatchId, setSelectedPatchId] = useState<string | null>(null);

  const [auditTarget, setAuditTarget] = useState(activeProject || 'projects/pulse-web-app');
  const [auditing, setAuditing] = useState(false);
  const [audits, setAudits] = useState<ProjectAuditReport[]>([]);

  const checkModel = useCallback(async (modelOverride?: string) => {
    setCheckingModel(true);
    try {
      const status = await api.checkGeminiStatus(modelOverride);
      setModelStatus(status);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Model check failed', 'error');
    } finally {
      setCheckingModel(false);
    }
  }, [onNotify]);

  const loadPatchesAndAudits = useCallback(async () => {
    try {
      const [pRes, aRes] = await Promise.all([api.listPatches(), api.listAudits()]);
      setPatches(pRes.patches);
      if (!selectedPatchId && pRes.patches[0]) setSelectedPatchId(pRes.patches[0].id);
      setAudits(aRes.audits);
    } catch {
      // ignore initial
    }
  }, [selectedPatchId]);

  useEffect(() => {
    checkModel();
    loadPatchesAndAudits();
  }, [checkModel, loadPatchesAndAudits]);

  useEffect(() => {
    if (initialPrompt) {
      setInput(initialPrompt);
      setSubTab('agent');
    }
  }, [initialPrompt]);

  useEffect(() => {
    if (activeProject) {
      setAuditTarget(activeProject);
    }
  }, [activeProject]);

  const handleModelSwitch = async (nextModel: string) => {
    try {
      await api.setGeminiModel(nextModel);
      onModelChanged?.(nextModel);
      onNotify(`Explicitly switched active Gemini model to ${nextModel}`);
      await checkModel(nextModel);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to switch model', 'error');
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || sending) return;
    const promptText = input.trim();
    const userMsg: AgentMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: promptText,
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setSending(true);

    try {
      const history = messages.map((m) => ({ role: m.role, content: m.content }));
      const res = await api.chatWithAgent(promptText, history, {
        activeFile: activeFile ?? undefined,
        activeProject,
      });
      const assistantMsg: AgentMessage = {
        id: `a_${Date.now()}`,
        role: 'assistant',
        content: res.reply,
        timestamp: new Date().toISOString(),
        model: res.model,
        toolCalls: res.toolCalls,
        stagedPatchIds: res.stagedPatchIds,
      };
      setMessages((prev) => [...prev, assistantMsg]);
      if (res.stagedPatchIds.length > 0) {
        await loadPatchesAndAudits();
        setSelectedPatchId(res.stagedPatchIds[0]);
        onNotify(`Gemini staged ${res.stagedPatchIds.length} patch(es) in Live Change View for your approval.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gemini request failed';
      setMessages((prev) => [
        ...prev,
        {
          id: `err_${Date.now()}`,
          role: 'assistant',
          content: '',
          error: msg,
          timestamp: new Date().toISOString(),
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  const handleRunAudit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuditing(true);
    try {
      const res = await api.runProjectAudit(auditTarget.trim());
      setAudits((prev) => [res.report, ...prev]);
      onAuditCompleted(res.report);
      onNotify(`Audit complete: ${res.report.findings.length} evidence-backed finding(s).`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Project audit failed', 'error');
    } finally {
      setAuditing(false);
    }
  };

  const handleResolvePatch = async (patchId: string, action: 'apply' | 'reject' | 'revert') => {
    try {
      const res = await api.resolvePatch(patchId, action);
      await loadPatchesAndAudits();
      if (action === 'apply') {
        onNotify(`Applied patch to ${res.patch.filePath} (checkpoint ${res.checkpointId ?? 'saved'})`);
        onPatchApplied();
      } else if (action === 'revert') {
        onNotify(`Reverted ${res.patch.filePath} to original content`);
        onPatchApplied();
      } else {
        onNotify(`Rejected patch for ${res.patch.filePath}`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Patch action failed', 'error');
    }
  };

  const pendingCount = patches.filter((p) => p.status === 'pending').length;
  const selectedPatch = patches.find((p) => p.id === selectedPatchId) ?? patches[0] ?? null;

  return (
    <div className="p-6 max-w-[1480px] mx-auto space-y-5">
      {/* Header & Model Verification Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div className="space-y-1">
          <h1 className="text-xl font-bold text-slate-50">Gemini Autonomous Coding Agent</h1>
          <p className="text-xs text-slate-400">
            Inspect → Plan → Stage Diff → Manual Approval → Verify. Server-side Gemini proxy with strict model verification.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 max-w-full">
          <div className="flex items-center p-0.5 bg-[#0E172A] border border-slate-800 rounded-lg overflow-x-auto max-w-full">
            <button
              type="button"
              onClick={() => setSubTab('agent')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 ${
                subTab === 'agent' ? 'bg-[#152238] text-cyan-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Coding Agent
            </button>
            <button
              type="button"
              onClick={() => setSubTab('changes')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 ${
                subTab === 'changes' ? 'bg-[#152238] text-cyan-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Live Change View ({pendingCount})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('audit')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 ${
                subTab === 'audit' ? 'bg-[#152238] text-cyan-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Project Auditor
            </button>
          </div>
        </div>
      </div>

      {/* Model Availability Status Banner (Strict Part 8 Rule) */}
      <div
        className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs ${
          modelStatus?.available
            ? 'bg-[#0E172A] border-slate-800'
            : 'bg-amber-950/20 border-amber-500/40'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {modelStatus?.available ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
          )}
          <div className="min-w-0">
            <p className="text-slate-100 font-medium">
              Active Model: <span className="font-mono text-cyan-300">{modelStatus?.activeModel ?? 'gemini-3.5-flash-lite'}</span>
              {' · '}
              <span className={modelStatus?.available ? 'text-emerald-400' : 'text-amber-300'}>
                {checkingModel ? 'Verifying live API...' : modelStatus?.available ? 'Verified Available' : 'Unavailable / Config Error'}
              </span>
            </p>
            {modelStatus?.error && <p className="text-amber-200/90 mt-0.5 break-words">{modelStatus.error}</p>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto max-w-full">
          <select
            aria-label="Explicitly select verified Gemini model"
            value={modelStatus?.activeModel ?? 'gemini-3.5-flash-lite'}
            onChange={(e) => handleModelSwitch(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg bg-[#070D19] border border-slate-700 font-mono text-xs text-slate-200 min-w-0 flex-1 sm:flex-none max-w-full"
          >
            {(modelStatus?.supportedAlternatives ?? [
              { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite', note: '' },
              { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', note: '' },
            ]).map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label} ({opt.id})
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={checkingModel}
            onClick={() => checkModel()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#152238] border border-slate-700 text-slate-200 hover:border-cyan-500/50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checkingModel ? 'animate-spin' : ''}`} />
            Verify
          </button>
        </div>
      </div>

      {/* Sub-Tab 1: Autonomous Coding Agent Chat */}
      {subTab === 'agent' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-8 bg-[#0E172A] border border-slate-800 rounded-xl flex flex-col min-h-[540px]">
            <div className="flex-1 p-5 space-y-4 overflow-y-auto max-h-[520px]">
              {messages.length === 0 ? (
                <div className="space-y-4 py-6">
                  <p className="text-sm text-slate-300">
                    Ask Gemini to inspect workspace files, run scripts, analyze the imported APK, or stage a reviewed code patch.
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {[
                      'Inspect projects/pulse-web-app and propose a patch to add a task counter persistence feature.',
                      'Run projects/script-lab/benchmark.js and report its verified output.',
                      'Inspect apks/fieldops_sample_v1.apk and summarize its activities, permissions, and DEX classes.',
                      'Review projects/script-lab/MainActivity.kt for potential Android lifecycle or null-safety risks.',
                    ].map((starter) => (
                      <button
                        key={starter}
                        type="button"
                        onClick={() => setInput(starter)}
                        className="text-left p-3 rounded-lg bg-[#070D19] border border-slate-800 text-xs text-slate-300 hover:border-cyan-500/50 transition-colors"
                      >
                        {starter}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((m) => (
                  <div
                    key={m.id}
                    className={`rounded-xl p-4 space-y-2.5 break-words ${
                      m.role === 'user'
                        ? 'bg-[#152238] border border-slate-700/80 ml-2 sm:ml-8'
                        : 'bg-[#070D19] border border-slate-800 mr-1 sm:mr-4'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[11px] font-mono text-slate-500">
                      <span>{m.role === 'user' ? 'Developer' : `Gemini Agent · ${m.model ?? 'error'}`}</span>
                      <span>{new Date(m.timestamp).toLocaleTimeString()}</span>
                    </div>

                    {m.toolCalls && m.toolCalls.length > 0 && (
                      <div className="space-y-1.5 border-y border-slate-800/80 py-2">
                        <p className="text-[11px] font-medium text-cyan-400">Executed Workspace Tools ({m.toolCalls.length})</p>
                        {m.toolCalls.map((tc) => (
                          <div key={tc.id} className="text-[11px] font-mono flex items-center justify-between gap-2 text-slate-300">
                            <span className="truncate">
                              {tc.toolName} → {tc.summary}
                            </span>
                            <span className={tc.status === 'ok' ? 'text-emerald-400 shrink-0' : 'text-rose-400 shrink-0'}>
                              {tc.status} · {tc.durationMs}ms
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {m.error ? (
                      <p className="text-xs font-mono text-rose-300">{m.error}</p>
                    ) : (
                      <div className="text-sm text-slate-200 whitespace-pre-wrap leading-relaxed">{m.content}</div>
                    )}

                    {m.stagedPatchIds && m.stagedPatchIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedPatchId(m.stagedPatchIds![0]);
                          setSubTab('changes');
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/15 border border-cyan-500/40 text-xs font-medium text-cyan-300 hover:bg-cyan-500/25"
                      >
                        <GitPullRequestDraft className="w-3.5 h-3.5" />
                        Review Staged Diff in Live Change View
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>

            <form onSubmit={handleSend} className="p-4 border-t border-slate-800 flex items-center gap-2.5">
              <input
                type="text"
                aria-label="Prompt Gemini Coding Agent"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask Gemini to inspect files, audit code, run scripts, or stage a diff..."
                className="flex-1 px-3.5 py-2.5 rounded-lg bg-[#070D19] border border-slate-700 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-cyan-500 text-slate-950 font-semibold text-sm hover:bg-cyan-400 disabled:opacity-50 whitespace-nowrap"
              >
                <Send className="w-4 h-4" />
                {sending ? 'Working...' : 'Send'}
              </button>
            </form>
          </div>

          {/* Right Panel: Active Context & Tool Registry */}
          <aside className="lg:col-span-4 space-y-4">
            <div className="bg-[#0E172A] border border-slate-800 rounded-xl p-5 space-y-3 text-xs">
              <div className="flex items-center gap-2">
                <Wrench className="w-4 h-4 text-cyan-400" />
                <h2 className="text-sm font-semibold text-slate-100">Active Agent Tool Registry</h2>
              </div>
              <p className="text-slate-400">
                Every tool executes real server-side workspace operations with strict path confinement and diff staging.
              </p>
              <ul className="space-y-1.5 font-mono text-slate-300">
                <li>list_files · Read workspace directories</li>
                <li>read_file · Read UTF-8 source files</li>
                <li>search_files · Project-wide text search</li>
                <li>propose_patch · Stage working-copy diff</li>
                <li>run_code · Execute sandboxed scripts</li>
                <li>inspect_apk · Parse real binary APKs</li>
              </ul>
              <div className="pt-2 border-t border-slate-800 text-slate-400">
                <p>Context File: <span className="font-mono text-slate-200">{activeFile ?? 'None'}</span></p>
                <p>Context Project: <span className="font-mono text-slate-200">{activeProject}</span></p>
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* Sub-Tab 2: Live Change View (Isolated Working Copy Diff Approval) */}
      {subTab === 'changes' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-4 bg-[#0E172A] border border-slate-800 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 bg-[#0B1324]">
              <h2 className="text-xs font-semibold text-slate-100">Staged Working-Copy Patches ({patches.length})</h2>
            </div>
            {patches.length === 0 ? (
              <div className="p-5 text-xs text-slate-500">
                No patches staged yet. Ask the Gemini Coding Agent to propose a code edit to review its unified diff here.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/70">
                {patches.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSelectedPatchId(p.id)}
                    className={`w-full px-4 py-3 text-left transition-colors ${
                      selectedPatch?.id === p.id ? 'bg-cyan-500/12' : 'hover:bg-[#152238]/60'
                    }`}
                  >
                    <p className="text-xs font-semibold text-slate-100 truncate">{p.title}</p>
                    <p className="text-[11px] font-mono text-slate-400 truncate mt-0.5">{p.filePath}</p>
                    <p className="text-[11px] font-mono mt-1">
                      <span className="text-emerald-400">+{p.addedLines}</span>{' '}
                      <span className="text-rose-400">-{p.removedLines}</span> ·{' '}
                      <span
                        className={
                          p.status === 'pending'
                            ? 'text-amber-400'
                            : p.status === 'applied'
                              ? 'text-emerald-400'
                              : 'text-slate-500'
                        }
                      >
                        {p.status}
                      </span>
                    </p>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-8 bg-[#0E172A] border border-slate-800 rounded-xl overflow-hidden flex flex-col">
            {selectedPatch ? (
              <>
                <div className="px-5 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-[#0B1324]">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100">{selectedPatch.title}</h3>
                    <p className="text-xs text-slate-400 mt-0.5">{selectedPatch.explanation}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {selectedPatch.status === 'pending' && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleResolvePatch(selectedPatch.id, 'apply')}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-500 text-slate-950 font-semibold text-xs hover:bg-emerald-400"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Approve &amp; Apply
                        </button>
                        <button
                          type="button"
                          onClick={() => handleResolvePatch(selectedPatch.id, 'reject')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#152238] border border-slate-700 text-slate-200 text-xs hover:border-rose-500/50"
                        >
                          <X className="w-3.5 h-3.5" />
                          Reject
                        </button>
                      </>
                    )}
                    {selectedPatch.status === 'applied' && (
                      <button
                        type="button"
                        onClick={() => handleResolvePatch(selectedPatch.id, 'revert')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/20 border border-amber-500/40 text-amber-300 text-xs"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Revert File
                      </button>
                    )}
                  </div>
                </div>
                <pre className="p-4 text-xs font-mono overflow-x-auto leading-6 max-h-[520px]">
                  {selectedPatch.unifiedDiff.split('\n').map((line, i) => (
                    <div
                      key={i}
                      className={
                        line.startsWith('+') && !line.startsWith('+++')
                          ? 'bg-emerald-500/12 text-emerald-300 px-2'
                          : line.startsWith('-') && !line.startsWith('---')
                            ? 'bg-rose-500/12 text-rose-300 px-2'
                            : line.startsWith('@@')
                              ? 'text-cyan-400 px-2'
                              : 'text-slate-300 px-2'
                      }
                    >
                      {line || ' '}
                    </div>
                  ))}
                </pre>
              </>
            ) : (
              <div className="p-8 text-xs text-slate-500">Select a staged patch on the left to inspect its diff.</div>
            )}
          </div>
        </div>
      )}

      {/* Sub-Tab 3: Structured Project Auditor */}
      {subTab === 'audit' && (
        <div className="space-y-5">
          <form onSubmit={handleRunAudit} className="bg-[#0E172A] border border-slate-800 rounded-xl p-4 flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[240px] space-y-1">
              <label htmlFor="audit-target" className="text-xs text-slate-400 block">
                Workspace Folder or File to Audit
              </label>
              <input
                id="audit-target"
                type="text"
                value={auditTarget}
                onChange={(e) => setAuditTarget(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#070D19] border border-slate-700 font-mono text-xs text-slate-100"
              />
            </div>
            <button
              type="submit"
              disabled={auditing}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-cyan-500 text-slate-950 font-semibold text-xs hover:bg-cyan-400 disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {auditing ? 'Auditing Real Files...' : 'Run Project Audit'}
            </button>
          </form>

          {audits.length === 0 ? (
            <div className="bg-[#0E172A] border border-slate-800 rounded-xl p-8 text-xs text-slate-400">
              No audit reports yet. Select a workspace folder such as <span className="font-mono text-cyan-300">projects/pulse-web-app</span> or{' '}
              <span className="font-mono text-cyan-300">projects/script-lab</span> and click <strong>Run Project Audit</strong>.
            </div>
          ) : (
            audits.map((rep) => (
              <div key={rep.id} className="bg-[#0E172A] border border-slate-800 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100 font-mono">{rep.targetPath}</h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {rep.filesScanned} files scanned · Model {rep.modelUsed} · {new Date(rep.createdAt).toLocaleString()}
                    </p>
                  </div>
                  <span className="text-xs font-mono text-cyan-300">{rep.findings.length} finding(s)</span>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">{rep.summary}</p>
                <div className="divide-y divide-slate-800/70">
                  {rep.findings.map((f) => (
                    <div key={f.id} className="py-3 space-y-1.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-100 flex items-center gap-2">
                          <ShieldAlert
                            className={`w-3.5 h-3.5 ${
                              f.severity === 'Critical' || f.severity === 'High'
                                ? 'text-rose-400'
                                : f.severity === 'Medium'
                                  ? 'text-amber-400'
                                  : 'text-cyan-400'
                            }`}
                          />
                          {f.severity} · {f.category} · {f.title}
                        </span>
                        <span className="font-mono text-slate-400">
                          {f.filePath}
                          {f.line ? `:${f.line}` : ''}
                        </span>
                      </div>
                      <p className="text-slate-400">Evidence: <span className="font-mono text-slate-300">{f.evidence}</span></p>
                      <p className="text-slate-400">Root Cause: {f.rootCause}</p>
                      <p className="text-cyan-300/90">Recommended Fix: {f.recommendedFix}</p>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
