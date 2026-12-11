import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bug,
  Check,
  CheckCircle2,
  Cpu,
  FolderTree,
  GitPullRequestDraft,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AgentClientAction,
  AgentMessage,
  DestinationId,
  GeminiModelStatus,
  ProjectAuditReport,
  ProjectIndexMap,
  StagedPatch,
} from '../types/workstation';
import { api } from '../services/api';
import { clearCloudChatHistory, fetchCloudChatHistory, saveCloudChatMessage } from '../services/firebaseClient';
import {
  clearLocalChatHistory,
  loadLocalChatHistory,
  mergeChatHistories,
  saveLocalChatHistory,
} from '../utils/chatHistory';

interface AiAgentViewProps {
  userId?: string | null;
  initialPrompt: string | null;
  onConsumeInitialPrompt?: () => void;
  activeFile: string | null;
  activeProject: string;
  activeApk?: string | null;
  availableApks?: string[];
  currentDestination?: DestinationId;
  themePreference?: 'dark' | 'light' | 'system';
  backendOffline?: boolean;
  onOpenSettings?: () => void;
  onExecuteClientActions?: (actions: AgentClientAction[]) => void;
  onPatchApplied: () => void;
  onAuditCompleted: (report: ProjectAuditReport) => void;
  onModelChanged?: (model: string) => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

const AGENT_TOOL_LIST = [
  'build_project_index · Map languages, entry points & configs',
  'list_files · Read workspace directories',
  'read_file · Read numbered UTF-8 source files',
  'search_files · Project-wide symbol & text search',
  'propose_patch · Stage diff with SHA-256 conflict hash',
  'compare_files · Unified diff between two files',
  'create_checkpoint · Safe pre-change snapshot',
  'list_checkpoints · List recoverable snapshots',
  'run_code · Execute scripts (.js, .ts, .py, .sh, C/C++)',
  'run_terminal · Allowlisted build & test commands',
  'inspect_build_capabilities · Real host toolchain probe',
  'list_apks · List disk, local & cloud-synced APKs',
  'inspect_apk · Decode AXML manifest, ARSC, layouts & DEX',
  'list_apk_entries · List all internal files/assets/libs in APK',
  'read_apk_entry · Read internal APK XML, assets, JSON & hex',
  'inspect_apk_dex_class · Reconstruct DEX Smali & pseudo-Java',
  'search_apk · Search DEX classes, strings, ARSC & XML in APK',
  'trace_apk_element · Tap-to-Code UI handler evidence',
  'get_app_state · Inspect current screen, theme & open artifacts',
  'control_app_navigate · Navigate app UI to any module',
  'open_apk_in_studio · Open any APK in Workshop or Explorer',
  'open_file_in_studio · Open any file in Code Studio',
  'set_app_theme · Switch app theme (dark/light/system)',
  'recall_tool_history · Recall past tool calls & inspected APKs',
  'list_my_github_repos · List connected GitHub account repositories',
  'search_public_github_repos · Search any public GitHub repo by name',
  'inspect_github_repo · Inspect files, branch & README of any GitHub repo',
  'read_github_file · Read code directly from any GitHub repo',
  'import_github_repo · Import a GitHub repo into workspace/projects',
];

export const AiAgentView: React.FC<AiAgentViewProps> = ({
  userId = null,
  initialPrompt,
  onConsumeInitialPrompt,
  activeFile,
  activeProject,
  activeApk = null,
  availableApks = [],
  currentDestination = 'ai',
  themePreference = 'dark',
  backendOffline = false,
  onOpenSettings,
  onExecuteClientActions,
  onPatchApplied,
  onAuditCompleted,
  onModelChanged,
  onNotify,
}) => {
  const [subTab, setSubTab] = useState<'agent' | 'changes' | 'audit'>('agent');
  const [engineMode, setEngineMode] = useState<'local-apk' | 'gemini-server'>(() =>
    backendOffline ? 'local-apk' : 'gemini-server',
  );
  const [selectedLocalApk, setSelectedLocalApk] = useState<string>('');
  const [modelStatus, setModelStatus] = useState<GeminiModelStatus | null>(null);
  const [checkingModel, setCheckingModel] = useState(false);

  const [messages, setMessages] = useState<AgentMessage[]>(() => loadLocalChatHistory(userId));
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (backendOffline) {
      setEngineMode('local-apk');
    }
  }, [backendOffline]);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, sending]);

  const appendPersistedMessage = useCallback(
    (msg: AgentMessage) => {
      setMessages((prev) => {
        const next = [...prev, msg];
        saveLocalChatHistory(next, userId);
        return next;
      });
      if (userId) {
        void saveCloudChatMessage(userId, msg).catch(() => {
          // Keep local chat history intact even if Firestore sync is temporarily unavailable
        });
      }
    },
    [userId],
  );

  // Sync local + cloud chat history when userId changes or component remounts
  useEffect(() => {
    const localHistory = loadLocalChatHistory(userId);
    setMessages(localHistory);
    if (!userId) return;
    let cancelled = false;
    void fetchCloudChatHistory(userId)
      .then((cloudHistory) => {
        if (cancelled) return;
        const merged = mergeChatHistories(loadLocalChatHistory(userId), cloudHistory);
        setMessages(merged);
        saveLocalChatHistory(merged, userId);
      })
      .catch(() => {
        // Keep local history silently on offline / rules delay
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const handleClearChat = () => {
    setMessages([]);
    clearLocalChatHistory(userId);
    if (userId) {
      void clearCloudChatHistory(userId).catch(() => {});
    }
    onNotify('Cleared Gemini chat history');
  };

  const [projectIndex, setProjectIndex] = useState<ProjectIndexMap | null>(null);
  const [loadingIndex, setLoadingIndex] = useState(false);
  const [repairTarget, setRepairTarget] = useState(activeFile || '');
  const [repairing, setRepairing] = useState(false);

  const [patches, setPatches] = useState<StagedPatch[]>([]);
  const [selectedPatchId, setSelectedPatchId] = useState<string | null>(null);

  const resolvedActiveApk = selectedLocalApk || activeApk || availableApks[0] || null;
  const [auditTarget, setAuditTarget] = useState(activeProject || resolvedActiveApk || 'projects');
  const [auditing, setAuditing] = useState(false);
  const [audits, setAudits] = useState<ProjectAuditReport[]>([]);

  const checkSeqRef = useRef(0);

  const checkModel = useCallback(
    async (modelOverride?: string, silentOnOffline = false, force = false) => {
      if (backendOffline) return;
      const seq = ++checkSeqRef.current;
      setCheckingModel(true);
      try {
        const status = await api.checkGeminiStatus(modelOverride, force);
        if (seq !== checkSeqRef.current) return;
        setModelStatus(status);
      } catch (err) {
        if (seq !== checkSeqRef.current) return;
        const msg = err instanceof Error ? err.message : 'Model verification failed';
        setModelStatus((prev) => ({
          requestedModel: prev?.requestedModel ?? 'gemini-3.5-flash-lite',
          activeModel: modelOverride ?? prev?.activeModel ?? 'gemini-3.5-flash-lite',
          available: false,
          checkedAt: new Date().toISOString(),
          error: msg,
          apiKeyConfigured: prev?.apiKeyConfigured ?? true,
          supportedAlternatives: prev?.supportedAlternatives ?? [
            { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite', note: '' },
            { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', note: '' },
          ],
        }));
        if (!silentOnOffline) {
          onNotify(msg, 'error');
        }
      } finally {
        if (seq === checkSeqRef.current) {
          setCheckingModel(false);
        }
      }
    },
    [backendOffline, onNotify],
  );

  const loadProjectIndex = useCallback(
    async (targetPath = activeProject || 'projects', refresh = false) => {
      setLoadingIndex(true);
      try {
        const res = await api.getProjectIndex(targetPath, refresh);
        setProjectIndex(res.index);
      } catch {
        // Ignore initial index errors
      } finally {
        setLoadingIndex(false);
      }
    },
    [activeProject],
  );

  const loadPatchesAndAudits = useCallback(async () => {
    try {
      const pRes = await api.listPatches();
      setPatches(pRes.patches);
      setSelectedPatchId((prev) => prev ?? pRes.patches[0]?.id ?? null);
      if (!backendOffline) {
        const aRes = await api.listAudits();
        setAudits(aRes.audits);
      }
    } catch {
      // ignore initial
    }
  }, [backendOffline]);

  useEffect(() => {
    void loadPatchesAndAudits();
    void loadProjectIndex(activeProject || 'projects', false);
    if (!backendOffline) {
      void checkModel(undefined, true);
    }
  }, [backendOffline, activeProject, checkModel, loadPatchesAndAudits, loadProjectIndex]);

  useEffect(() => {
    if (initialPrompt) {
      setInput(initialPrompt);
      setSubTab('agent');
      onConsumeInitialPrompt?.();
    }
  }, [initialPrompt, onConsumeInitialPrompt]);

  useEffect(() => {
    if (activeProject) {
      setAuditTarget(activeProject);
    } else if (resolvedActiveApk) {
      setAuditTarget(resolvedActiveApk);
    }
  }, [activeProject, resolvedActiveApk]);

  useEffect(() => {
    if (activeFile && /\.(js|ts|py|sh|c|cpp)$/i.test(activeFile)) {
      setRepairTarget(activeFile);
    }
  }, [activeFile]);

  const handleModelSwitch = async (nextModel: string) => {
    try {
      await api.setGeminiModel(nextModel);
      onModelChanged?.(nextModel);
      onNotify(`Explicitly switched active Gemini model to ${nextModel}`);
      await checkModel(nextModel, false, true);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to switch model', 'error');
    }
  };

  const buildRecentToolHistory = useCallback(() => {
    const out: {
      toolName: string;
      args: Record<string, unknown>;
      summary: string;
      status: 'ok' | 'error';
      timestamp: string;
    }[] = [];
    for (const m of messages) {
      if (!m.toolCalls || m.toolCalls.length === 0) continue;
      for (const tc of m.toolCalls) {
        out.push({
          toolName: tc.toolName,
          args: tc.args ?? {},
          summary: tc.summary,
          status: tc.status,
          timestamp: m.timestamp,
        });
      }
    }
    return out.slice(-30);
  }, [messages]);

  const runLocalPrompt = async (promptText: string) => {
    if (!promptText.trim() || sending) return;
    const cleaned = promptText.trim();
    const userMsg: AgentMessage = {
      id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      content: cleaned,
      timestamp: new Date().toISOString(),
    };
    const recentToolHistory = buildRecentToolHistory();
    appendPersistedMessage(userMsg);
    setInput('');
    setSending(true);
    try {
      const res = await api.runLocalApkReverseEngineer(cleaned, resolvedActiveApk, {
        availableApks,
        recentToolHistory,
      });
      const assistantMsg: AgentMessage = {
        id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        content: res.reply,
        timestamp: new Date().toISOString(),
        model: res.engineLabel,
        toolCalls: res.toolCalls,
        workflowStages: res.workflowStages,
        clientActions: res.clientActions,
      };
      appendPersistedMessage(assistantMsg);
      if (res.clientActions && res.clientActions.length > 0) {
        onExecuteClientActions?.(res.clientActions);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'On-device APK analysis failed';
      appendPersistedMessage({
        id: `err_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        content: '',
        model: 'On-Device Reverse Engineer (Local)',
        error: msg,
        timestamp: new Date().toISOString(),
      });
    } finally {
      setSending(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || sending) return;

    if (engineMode === 'local-apk' || backendOffline) {
      await runLocalPrompt(input);
      return;
    }

    const promptText = input.trim();
    const userMsg: AgentMessage = {
      id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      content: promptText,
      timestamp: new Date().toISOString(),
    };
    const history = messages
      .filter((m) => !m.error && m.content.trim().length > 0)
      .slice(-20)
      .map((m) => {
        if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
          const toolNotes = m.toolCalls
            .slice(0, 6)
            .map((tc) => `${tc.toolName}: ${tc.summary}`)
            .join('; ');
          return {
            role: m.role,
            content: `[Executed tools: ${toolNotes}]\n${m.content}`,
          };
        }
        return { role: m.role, content: m.content };
      });
    const recentToolHistory = buildRecentToolHistory();
    appendPersistedMessage(userMsg);
    setInput('');
    setSending(true);

    try {
      const res = await api.chatWithAgent(promptText, history, {
        activeFile: activeFile ?? undefined,
        activeProject,
        activeApk: resolvedActiveApk ?? undefined,
        availableApks,
        currentDestination,
        themePreference,
        recentToolHistory,
      });
      const assistantMsg: AgentMessage = {
        id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        content: res.reply,
        timestamp: new Date().toISOString(),
        model: res.model,
        toolCalls: res.toolCalls,
        stagedPatchIds: res.stagedPatchIds,
        workflowStages: res.workflowStages,
        clientActions: res.clientActions,
      };
      appendPersistedMessage(assistantMsg);
      if (res.stagedPatchIds.length > 0) {
        await loadPatchesAndAudits();
        setSelectedPatchId(res.stagedPatchIds[0]);
        onNotify(`Gemini staged ${res.stagedPatchIds.length} patch(es) in Live Change View for your approval.`);
      }
      if (res.clientActions && res.clientActions.length > 0) {
        onExecuteClientActions?.(res.clientActions);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gemini request failed';
      appendPersistedMessage({
        id: `err_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        content: '',
        error: msg,
        timestamp: new Date().toISOString(),
      });
    } finally {
      setSending(false);
    }
  };

  const handleRunAutoRepair = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repairTarget.trim() || repairing || backendOffline) return;
    setRepairing(true);
    setSubTab('agent');
    const target = repairTarget.trim();
    appendPersistedMessage({
      id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      content: `Run & Self-Repair: ${target}`,
      timestamp: new Date().toISOString(),
    });
    try {
      const res = await api.runAutoRepair(target);
      const execSummary = `Executed ${res.execution.command} → exit ${res.execution.exitCode ?? 'err'} (${res.execution.durationMs}ms)`;
      appendPersistedMessage({
        id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        content: `${execSummary}\n\n${res.reply}`,
        timestamp: new Date().toISOString(),
        model: res.model,
        toolCalls: res.toolCalls,
        stagedPatchIds: res.stagedPatchIds,
        workflowStages: res.workflowStages,
      });
      if (res.stagedPatchIds.length > 0) {
        await loadPatchesAndAudits();
        setSelectedPatchId(res.stagedPatchIds[0]);
        onNotify(`Self-Repair staged ${res.stagedPatchIds.length} patch(es) in Live Change View.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Auto-repair failed';
      appendPersistedMessage({
        id: `err_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        content: '',
        error: msg,
        timestamp: new Date().toISOString(),
      });
    } finally {
      setRepairing(false);
    }
  };

  const handleRunLocalApkAudit = async () => {
    setAuditing(true);
    try {
      const target = /\.(apk|apks|xapk)$/i.test(auditTarget.trim()) ? auditTarget.trim() : resolvedActiveApk;
      const res = await api.runLocalApkAudit(target);
      setAudits((prev) => [res.report, ...prev]);
      onAuditCompleted(res.report);
      onNotify(`On-device APK audit complete: ${res.report.findings.length} finding(s).`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'On-device APK audit failed', 'error');
    } finally {
      setAuditing(false);
    }
  };

  const handleRunAudit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (backendOffline || engineMode === 'local-apk') {
      await handleRunLocalApkAudit();
      return;
    }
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

  const handleResolvePatch = async (patchId: string, action: 'apply' | 'reject' | 'revert', force = false) => {
    try {
      const res = await api.resolvePatch(patchId, action, force);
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
      await loadPatchesAndAudits();
      onNotify(err instanceof Error ? err.message : 'Patch action failed', 'error');
    }
  };

  const pendingCount = patches.filter((p) => p.status === 'pending').length;
  const selectedPatch = patches.find((p) => p.id === selectedPatchId) ?? patches[0] ?? null;

  return (
    <div className="p-6 max-w-[1480px] mx-auto space-y-5">
      {/* Header & Sub-Tabs */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div className="space-y-1">
          <h1 className="text-xl font-bold text-slate-50">Gemini Autonomous Development Agent</h1>
          <p className="text-xs text-slate-400">
            Understand → Inspect → Plan → Stage Diff → Test → Repair → Verify → Report. Real workstation tools with conflict-checked patching.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 max-w-full">
          <div className="flex flex-wrap items-center p-0.5 bg-panel border border-slate-800 rounded-lg max-w-full">
            <button
              type="button"
              onClick={() => setSubTab('agent')}
              className={`px-2.5 sm:px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 ${
                subTab === 'agent' ? 'bg-elevated text-cyan-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Coding Agent
            </button>
            <button
              type="button"
              onClick={() => setSubTab('changes')}
              className={`px-2.5 sm:px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 ${
                subTab === 'changes' ? 'bg-elevated text-cyan-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Live Changes ({pendingCount})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('audit')}
              className={`px-2.5 sm:px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 ${
                subTab === 'audit' ? 'bg-elevated text-cyan-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Auditor
            </button>
          </div>
        </div>
      </div>

      {/* Engine Mode & Model Availability Bar */}
      <div
        className={`rounded-xl border px-4 py-3 space-y-3 text-xs ${
          engineMode === 'local-apk' || modelStatus?.available
            ? 'bg-panel border-slate-800'
            : 'bg-amber-950/20 border-amber-500/40'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center p-0.5 bg-canvas border border-slate-800 rounded-lg max-w-full">
            <button
              type="button"
              onClick={() => setEngineMode('local-apk')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
                engineMode === 'local-apk'
                  ? 'bg-cyan-500/18 text-cyan-300 border border-cyan-500/35'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Cpu className="w-3.5 h-3.5" />
              On-Device Reverse Engineer
            </button>
            <button
              type="button"
              onClick={() => setEngineMode('gemini-server')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
                engineMode === 'gemini-server'
                  ? 'bg-cyan-500/18 text-cyan-300 border border-cyan-500/35'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Gemini Server Agent
            </button>
          </div>

          {engineMode === 'local-apk' ? (
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto max-w-full">
              {availableApks.length > 0 && (
                <select
                  aria-label="Target APK for On-Device Reverse Engineer"
                  value={resolvedActiveApk ?? ''}
                  onChange={(e) => setSelectedLocalApk(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg bg-canvas border border-slate-700 font-mono text-xs text-slate-200 min-w-0 flex-1 sm:flex-none max-w-full"
                >
                  {availableApks.map((apk) => (
                    <option key={apk} value={apk}>
                      {apk.split('/').pop()}
                    </option>
                  ))}
                </select>
              )}
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 font-medium whitespace-nowrap">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Ready Locally (0ms Wait)
              </span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto max-w-full">
              {backendOffline && onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-400 text-slate-950 font-semibold text-xs hover:bg-amber-300 whitespace-nowrap shrink-0"
                >
                  Configure Server URL
                </button>
              )}
              <select
                aria-label="Explicitly select verified Gemini model"
                disabled={backendOffline}
                value={modelStatus?.activeModel ?? 'gemini-3.5-flash-lite'}
                onChange={(e) => handleModelSwitch(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg bg-canvas border border-slate-700 font-mono text-xs text-slate-200 min-w-0 flex-1 sm:flex-none max-w-full disabled:opacity-50"
              >
                {(
                  modelStatus?.supportedAlternatives ?? [
                    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite', note: '' },
                    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', note: '' },
                  ]
                ).map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label} ({opt.id})
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={checkingModel || backendOffline}
                onClick={() => checkModel(undefined, false, true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-elevated border border-slate-700 text-slate-200 hover:border-cyan-500/50 whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checkingModel ? 'animate-spin' : ''}`} />
                {checkingModel ? 'Verifying...' : 'Verify'}
              </button>
            </div>
          )}
        </div>

        <div className="flex items-start gap-2.5 min-w-0 pt-2 border-t border-slate-800/70">
          {engineMode === 'local-apk' ? (
            <>
              <Cpu className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-slate-100 font-medium">
                  Local Static Engine ·{' '}
                  <span className="text-emerald-400">Runs directly on your device without Render or external servers</span>
                </p>
                <p className="text-slate-400 mt-0.5 break-words">
                  Instantly decodes AXML manifests, permissions, exported components, DEX Smali/pseudo-Java, network endpoints, and security findings for any uploaded APK.
                </p>
              </div>
            </>
          ) : (
            <>
              {modelStatus?.available ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                <p className="text-slate-100 font-medium">
                  Active Model: <span className="font-mono text-cyan-300">{modelStatus?.activeModel ?? 'gemini-3.5-flash-lite'}</span>
                  {' · '}
                  <span className={modelStatus?.available ? 'text-emerald-400' : 'text-amber-300'}>
                    {backendOffline
                      ? 'Backend Server Required'
                      : checkingModel
                        ? 'Verifying live API...'
                        : modelStatus?.available
                          ? 'Verified Available'
                          : modelStatus && !modelStatus.apiKeyConfigured
                            ? 'Server Secret Required'
                            : 'Verification Unavailable'}
                  </span>
                </p>
                {backendOffline ? (
                  <p className="text-amber-200/90 mt-0.5 break-words">
                    Gemini runs strictly on your backend server via <span className="font-mono">GEMINI_API_KEY</span>. Switch to <strong>On-Device Reverse Engineer</strong> above for instant local APK analysis, or connect a server URL in Settings.
                  </p>
                ) : (
                  modelStatus?.error && <p className="text-amber-200/90 mt-0.5 break-words">{modelStatus.error}</p>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Sub-Tab 1: Autonomous Coding Agent & On-Device APK Reverse Engineer */}
      {subTab === 'agent' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-8 bg-panel border border-slate-800 rounded-xl flex flex-col min-h-[540px]">
            <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-slate-300">
                Conversation History {messages.length > 0 ? `(${messages.length})` : ''}
              </span>
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearChat}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 text-[11px] text-slate-300 hover:border-rose-500/50 hover:text-rose-300"
                >
                  <Trash2 className="w-3 h-3" />
                  Clear Chat
                </button>
              )}
            </div>
            <div ref={chatScrollRef} className="flex-1 p-5 space-y-4 overflow-y-auto max-h-[540px]">
              {messages.length === 0 ? (
                <div className="space-y-3 py-4">
                  <p className="text-sm text-slate-300">
                    {engineMode === 'local-apk'
                      ? 'Run instant on-device APK reverse engineering right here with zero server latency. Inspect decoded AndroidManifest.xml, permissions, exported components, DEX Smali/pseudo-Java classes, endpoints, and security risks.'
                      : 'Enter an engineering or APK reverse-engineering task below. The agent inspects real workspace files and decoded APKs (AXML manifest, ARSC resources, layouts, DEX Smali/pseudo-Java), stages conflict-checked diffs for manual approval, runs sandboxed verification, and remembers context across turns.'}
                  </p>
                  {resolvedActiveApk && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          const p = `Reverse engineer ${resolvedActiveApk}: inspect the decoded AndroidManifest.xml, permissions, exported components, layouts, and DEX classes, and summarize architecture and security findings.`;
                          if (engineMode === 'local-apk') {
                            void runLocalPrompt(p);
                          } else {
                            setInput(p);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/12 border border-cyan-500/35 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        Reverse Engineer {resolvedActiveApk.split('/').pop()}
                      </button>
                      {engineMode === 'local-apk' && (
                        <>
                          <button
                            type="button"
                            onClick={() => void runLocalPrompt('manifest')}
                            className="px-2.5 py-1.5 rounded-lg bg-elevated border border-slate-700 text-xs text-slate-200 hover:border-cyan-500/50"
                          >
                            Manifest XML
                          </button>
                          <button
                            type="button"
                            onClick={() => void runLocalPrompt('endpoints')}
                            className="px-2.5 py-1.5 rounded-lg bg-elevated border border-slate-700 text-xs text-slate-200 hover:border-cyan-500/50"
                          >
                            Endpoints &amp; Secrets
                          </button>
                          <button
                            type="button"
                            onClick={() => void runLocalPrompt('layouts')}
                            className="px-2.5 py-1.5 rounded-lg bg-elevated border border-slate-700 text-xs text-slate-200 hover:border-cyan-500/50"
                          >
                            Decoded Layouts
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                messages.map((m) => (
                  <div
                    key={m.id}
                    className={`rounded-xl p-4 space-y-2.5 break-words ${
                      m.role === 'user'
                        ? 'bg-elevated border border-slate-700/80 ml-2 sm:ml-8'
                        : 'bg-canvas border border-slate-800 mr-1 sm:mr-4'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[11px] font-mono text-slate-500">
                      <span>
                        {m.role === 'user'
                          ? 'Developer'
                          : m.model?.startsWith('On-Device')
                            ? m.model
                            : `Gemini Agent · ${m.model ?? 'error'}`}
                      </span>
                      <span>{new Date(m.timestamp).toLocaleTimeString()}</span>
                    </div>

                    {m.workflowStages && m.workflowStages.length > 0 && (
                      <div className="text-[11px] font-mono text-cyan-300/90 border-b border-slate-800/80 pb-2">
                        Workflow: {m.workflowStages.join(' → ')}
                      </div>
                    )}

                    {m.toolCalls && m.toolCalls.length > 0 && (
                      <div className="space-y-1.5 border-b border-slate-800/80 pb-2">
                        <p className="text-[11px] font-medium text-cyan-400">Executed Workspace Tools ({m.toolCalls.length})</p>
                        {m.toolCalls.map((tc) => (
                          <div key={tc.id} className="text-[11px] font-mono flex items-center justify-between gap-2 text-slate-300">
                            <span className="truncate">
                              {tc.toolName} → {tc.summary}
                            </span>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className={tc.status === 'ok' ? 'text-emerald-400' : 'text-rose-400'}>
                                {tc.status} · {tc.durationMs}ms
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  setInput(
                                    `Recall and re-run ${tc.toolName} with args ${JSON.stringify(tc.args ?? {})}`,
                                  )
                                }
                                title={`Recall ${tc.toolName} into prompt`}
                                className="px-1.5 py-0.5 rounded border border-slate-700 text-[10px] text-cyan-300 hover:border-cyan-500/60 hover:bg-cyan-500/10"
                              >
                                Recall
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {m.error ? (
                      <p className="text-xs font-mono text-rose-300">{m.error}</p>
                    ) : (
                      <div className="text-sm text-slate-200 whitespace-pre-wrap leading-relaxed">{m.content}</div>
                    )}

                    {m.clientActions && m.clientActions.length > 0 && onExecuteClientActions && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {m.clientActions.map((act, idx) => (
                          <button
                            key={`${m.id}_act_${idx}`}
                            type="button"
                            onClick={() => onExecuteClientActions([act])}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/12 border border-emerald-500/35 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
                          >
                            {act.label}
                          </button>
                        ))}
                      </div>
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
                aria-label={
                  engineMode === 'local-apk'
                    ? 'Prompt On-Device APK Reverse Engineer'
                    : 'Prompt Gemini Autonomous Development Agent'
                }
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={
                  engineMode === 'local-apk'
                    ? 'Try: "reverse engineer", "manifest", "endpoints", "decompile MainActivity", or "search token"...'
                    : 'Describe a feature, bug fix, APK trace, or build/test task...'
                }
                className="flex-1 px-3.5 py-2.5 rounded-lg bg-canvas border border-slate-700 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
              />
              <button
                type="submit"
                disabled={sending || (engineMode === 'gemini-server' && backendOffline) || !input.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-cyan-500 text-slate-950 font-semibold text-sm hover:bg-cyan-400 disabled:opacity-50 whitespace-nowrap"
              >
                <Send className="w-4 h-4" />
                {sending ? 'Working...' : engineMode === 'local-apk' ? 'Analyze' : 'Send'}
              </button>
            </form>
          </div>

          {/* Right Panel: Project Map, Auto-Repair & Tool Registry */}
          <aside className="lg:col-span-4 space-y-4">
            {/* Section 3: Project Index Map */}
            <div className="bg-panel border border-slate-800 rounded-xl p-4 space-y-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FolderTree className="w-4 h-4 text-cyan-400" />
                  <h2 className="text-sm font-semibold text-slate-100">Project Index Map</h2>
                </div>
                <button
                  type="button"
                  disabled={loadingIndex}
                  onClick={() => void loadProjectIndex(activeProject || 'projects', true)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 text-[11px] text-slate-300 hover:bg-slate-800 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingIndex ? 'animate-spin' : ''}`} />
                  Re-index
                </button>
              </div>
              {projectIndex ? (
                <div className="space-y-2 text-[11px]">
                  <div className="font-mono text-slate-300">
                    {projectIndex.projectPath} · {projectIndex.totalFiles} files · {projectIndex.totalFolders} folders
                  </div>
                  {projectIndex.languages.length > 0 && (
                    <div className="text-slate-400">
                      Languages:{' '}
                      <span className="font-mono text-cyan-300">
                        {projectIndex.languages.map((l) => `${l.language} (${l.count})`).join(', ')}
                      </span>
                    </div>
                  )}
                  {projectIndex.entryPoints.length > 0 && (
                    <div className="text-slate-400">
                      Entry points:{' '}
                      <span className="font-mono text-slate-200">{projectIndex.entryPoints.slice(0, 4).join(', ')}</span>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-slate-500 text-[11px]">
                  {backendOffline ? 'Connect backend server to inspect project structure.' : 'Indexing active workspace project...'}
                </p>
              )}
            </div>

            {/* Section 7: Error Detection & Self-Repair */}
            <form onSubmit={handleRunAutoRepair} className="bg-panel border border-slate-800 rounded-xl p-4 space-y-2.5 text-xs">
              <div className="flex items-center gap-2">
                <Bug className="w-4 h-4 text-cyan-400" />
                <h2 className="text-sm font-semibold text-slate-100">Run &amp; Self-Repair</h2>
              </div>
              <p className="text-[11px] text-slate-400">
                Executes a real workspace file, captures actual stdout/stderr/exit code, and lets Gemini diagnose and stage a minimal fix.
              </p>
              <div className="flex gap-2">
                <input
                  type="text"
                  aria-label="Workspace file to execute and repair"
                  value={repairTarget}
                  onChange={(e) => setRepairTarget(e.target.value)}
                  placeholder="Workspace file path to run"
                  className="flex-1 min-w-0 px-2.5 py-1.5 rounded bg-canvas border border-slate-700 font-mono text-[11px] text-slate-100"
                />
                <button
                  type="submit"
                  disabled={repairing || backendOffline || !repairTarget.trim()}
                  className="px-3 py-1.5 rounded bg-cyan-500 text-slate-950 font-semibold text-xs hover:bg-cyan-400 disabled:opacity-50 whitespace-nowrap"
                >
                  {repairing ? 'Running...' : 'Run & Repair'}
                </button>
              </div>
            </form>

            {/* Section 5: Real Tool Execution Registry */}
            <div className="bg-panel border border-slate-800 rounded-xl p-4 space-y-2.5 text-xs">
              <div className="flex items-center gap-2">
                <Wrench className="w-4 h-4 text-cyan-400" />
                <h2 className="text-sm font-semibold text-slate-100">
                  Workstation Tool Registry ({AGENT_TOOL_LIST.length})
                </h2>
              </div>
              <ul className="space-y-1 font-mono text-[11px] text-slate-300">
                {AGENT_TOOL_LIST.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
              <div className="pt-2 border-t border-slate-800 text-[11px] text-slate-400 space-y-0.5">
                <p>
                  Active File: <span className="font-mono text-slate-200">{activeFile ?? 'None'}</span>
                </p>
                <p>
                  Active Project: <span className="font-mono text-slate-200">{activeProject || 'None'}</span>
                </p>
                <p>
                  Active APK:{' '}
                  <span className="font-mono text-cyan-300">{resolvedActiveApk ?? 'None loaded'}</span>
                </p>
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* Sub-Tab 2: Live Change View (Isolated Working Copy Diff & Conflict Detection) */}
      {subTab === 'changes' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-4 bg-panel border border-slate-800 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 bg-subtle">
              <h2 className="text-xs font-semibold text-slate-100">Staged Working-Copy Patches ({patches.length})</h2>
            </div>
            {patches.length === 0 ? (
              <div className="p-5 text-xs text-slate-500">
                No patches staged yet. Ask the Gemini Autonomous Development Agent to propose a code edit to review its unified diff here.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/70">
                {patches.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSelectedPatchId(p.id)}
                    className={`w-full px-4 py-3 text-left transition-colors ${
                      selectedPatch?.id === p.id ? 'bg-cyan-500/12' : 'hover:bg-elevated/60'
                    }`}
                  >
                    <p className="text-xs font-semibold text-slate-100 truncate">{p.title}</p>
                    <p className="text-[11px] font-mono text-slate-400 truncate mt-0.5">{p.filePath}</p>
                    <p className="text-[11px] font-mono mt-1">
                      <span className="text-emerald-400">+{p.addedLines}</span>{' '}
                      <span className="text-rose-400">-{p.removedLines}</span> ·{' '}
                      <span
                        className={
                          p.conflictDetected
                            ? 'text-rose-400'
                            : p.status === 'pending'
                              ? 'text-amber-400'
                              : p.status === 'applied'
                                ? 'text-emerald-400'
                                : 'text-slate-500'
                        }
                      >
                        {p.conflictDetected ? 'conflict' : p.status}
                      </span>
                    </p>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-8 bg-panel border border-slate-800 rounded-xl overflow-hidden flex flex-col">
            {selectedPatch ? (
              <>
                <div className="px-5 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-subtle">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100">{selectedPatch.title}</h3>
                    <p className="text-xs text-slate-400 mt-0.5">{selectedPatch.explanation}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {selectedPatch.status === 'pending' && (
                      <>
                        {selectedPatch.conflictDetected ? (
                          <button
                            type="button"
                            onClick={() => handleResolvePatch(selectedPatch.id, 'apply', true)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-500 text-slate-950 font-semibold text-xs hover:bg-amber-400"
                          >
                            <AlertTriangle className="w-3.5 h-3.5" />
                            Force Apply (With Checkpoint)
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleResolvePatch(selectedPatch.id, 'apply', false)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-500 text-slate-950 font-semibold text-xs hover:bg-emerald-400"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Approve &amp; Apply
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleResolvePatch(selectedPatch.id, 'reject')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-elevated border border-slate-700 text-slate-200 text-xs hover:border-rose-500/50"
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
                {selectedPatch.conflictDetected && (
                  <div className="px-5 py-2.5 bg-rose-950/40 border-b border-rose-500/40 text-xs text-rose-200 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                    <span>
                      Conflict detected: <span className="font-mono">{selectedPatch.filePath}</span> changed on disk since this patch was staged. Review before using Force Apply.
                    </span>
                  </div>
                )}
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
          <form onSubmit={handleRunAudit} className="bg-panel border border-slate-800 rounded-xl p-4 flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[240px] space-y-1">
              <label htmlFor="audit-target" className="text-xs text-slate-400 block">
                Workspace Folder, File, or APK Path to Audit
              </label>
              <input
                id="audit-target"
                type="text"
                value={auditTarget}
                onChange={(e) => setAuditTarget(e.target.value)}
                placeholder="projects/my-app or apks/app.apk"
                className="w-full px-3 py-2 rounded-lg bg-canvas border border-slate-700 font-mono text-xs text-slate-100"
              />
            </div>
            {resolvedActiveApk && auditTarget !== resolvedActiveApk && (
              <button
                type="button"
                onClick={() => setAuditTarget(resolvedActiveApk)}
                className="px-3 py-2 rounded-lg bg-elevated border border-slate-700 text-xs font-mono text-cyan-300 hover:border-cyan-500/50"
              >
                Use Active APK
              </button>
            )}
            <button
              type="button"
              disabled={auditing || (!resolvedActiveApk && !/\.(apk|apks|xapk)$/i.test(auditTarget.trim()))}
              onClick={() => void handleRunLocalApkAudit()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-elevated border border-cyan-500/40 text-cyan-300 font-semibold text-xs hover:bg-cyan-500/15 disabled:opacity-50 whitespace-nowrap"
            >
              <Cpu className="w-3.5 h-3.5" />
              {auditing ? 'Auditing...' : 'On-Device APK Audit'}
            </button>
            <button
              type="submit"
              disabled={auditing || (engineMode === 'gemini-server' && backendOffline) || !auditTarget.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-cyan-500 text-slate-950 font-semibold text-xs hover:bg-cyan-400 disabled:opacity-50 whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {auditing ? 'Auditing...' : engineMode === 'local-apk' || backendOffline ? 'Run Local Audit' : 'Run Gemini Audit'}
            </button>
          </form>

          {audits.length === 0 ? (
            <div className="bg-panel border border-slate-800 rounded-xl p-8 text-xs text-slate-400">
              No audit reports yet. Click <strong>On-Device APK Audit</strong> for instant local static security analysis (no Render server required), or enter a workspace path and run a Gemini Server Audit.
            </div>
          ) : (
            audits.map((rep) => (
              <div key={rep.id} className="bg-panel border border-slate-800 rounded-xl p-5 space-y-4">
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
                      <p className="text-slate-400">
                        Evidence: <span className="font-mono text-slate-300">{f.evidence}</span>
                      </p>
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
