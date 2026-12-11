import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Prism } from '../utils/prismSetup';
import {
  AlertCircle,
  CheckCircle2,
  Code2,
  GitCompare,
  Layers,
  Plus,
  RotateCcw,
  Save,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import type { ApkAnalysisReport, ApkLayoutNode, TapToCodeTrace } from '../types/workstation';
import { api, formatBytes } from '../services/api';
import {
  computeSimpleLineDiff,
  findNodeLineInXml,
  insertWidgetIntoLayoutXml,
  parseAndroidLayoutXml,
  updateNodeAttributeInXml,
  type QuickWidgetKind,
} from '../utils/apkLivePreview';
import { ApkLivePreviewPane } from './ApkLivePreviewPane';

interface ApkExplorerLiveViewProps {
  report: ApkAnalysisReport;
  onAskAiAboutTrace: (prompt: string) => void;
  onLoadApkPath: (apkPath: string) => void;
  onWorkspaceMutated?: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

interface RebuildSummary {
  outputPath: string;
  sha256: string;
  size: number;
  signedWith: string;
  originalPreserved: string;
  compiledEntries: string[];
  warnings: string[];
}

function findNodeInTree(node: ApkLayoutNode | null, id: string | null): ApkLayoutNode | null {
  if (!node || !id) return null;
  if (node.id === id) return node;
  for (const child of node.children) {
    const found = findNodeInTree(child, id);
    if (found) return found;
  }
  return null;
}

export const ApkExplorerLiveView: React.FC<ApkExplorerLiveViewProps> = ({
  report,
  onAskAiAboutTrace,
  onLoadApkPath,
  onWorkspaceMutated,
  onNotify,
}) => {
  const [activeLayoutIdx, setActiveLayoutIdx] = useState(0);
  const [panelBTab, setPanelBTab] = useState<'layout' | 'arsc' | 'manifest' | 'smali' | 'pseudo-java' | 'files' | 'diff'>(
    () => (report.layouts.length > 0 ? 'layout' : 'manifest'),
  );
  const [showSyntaxHighlight, setShowSyntaxHighlight] = useState(false);

  // Live editable drafts scoped to current APK report ID
  const [layoutDrafts, setLayoutDrafts] = useState<Record<string, string>>({});
  const [manifestDraft, setManifestDraft] = useState<string>(report.manifest.rawDecodedXml);
  const [resourceOverrides, setResourceOverrides] = useState<Record<string, string>>({});
  const [arscSearch, setArscSearch] = useState('');

  // Searchable DEX class selector for Smali & Pseudo-Java live code views
  const [dexClassFilter, setDexClassFilter] = useState('');
  const [selectedDexClassName, setSelectedDexClassName] = useState<string>('');

  // Live APK archive file browser & on-demand decoded source viewer
  const [entryFilter, setEntryFilter] = useState('');
  const [selectedEntryPath, setSelectedEntryPath] = useState<string | null>(null);
  const [entryViewerState, setEntryViewerState] = useState<{
    loading: boolean;
    error: string | null;
    data: { entryPath: string; size: number; isBinary: boolean; decodedFromAxml: boolean; content: string } | null;
  }>({ loading: false, error: null, data: null });

  // Selection & Tap-to-Code trace
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [trace, setTrace] = useState<TapToCodeTrace | null>(null);
  const [tracing, setTracing] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [rebuildSummary, setRebuildSummary] = useState<RebuildSummary | null>(null);

  // Cache last valid parsed layout tree per screen so malformed XML never blanks the preview
  const lastValidTreeRef = useRef<Record<string, ApkLayoutNode>>({});
  const entryLoadSeqRef = useRef(0);

  useEffect(() => {
    setActiveLayoutIdx(0);
    setPanelBTab(report.layouts.length > 0 ? 'layout' : 'manifest');
    setLayoutDrafts({});
    setManifestDraft(report.manifest.rawDecodedXml);
    setResourceOverrides({});
    setSelectedNodeId(null);
    setTrace(null);
    setRebuildSummary(null);
    setDexClassFilter('');
    setSelectedDexClassName(report.dexFiles[0]?.classes[0]?.className ?? '');
    setEntryFilter('');
    setSelectedEntryPath(null);
    setEntryViewerState({ loading: false, error: null, data: null });
    const initialCache: Record<string, ApkLayoutNode> = {};
    for (const scr of report.layouts) {
      initialCache[scr.layoutFile] = scr.rootNode;
    }
    lastValidTreeRef.current = initialCache;
  }, [report]);

  const allDexClasses = useMemo(
    () =>
      report.dexFiles.flatMap((dex) =>
        dex.classes.map((cls) => ({
          dexName: dex.name,
          ...cls,
        })),
      ),
    [report.dexFiles],
  );

  const filteredDexClasses = useMemo(() => {
    const q = dexClassFilter.trim().toLowerCase();
    if (!q) return allDexClasses.slice(0, 250);
    return allDexClasses
      .filter((c) => c.className.toLowerCase().includes(q) || c.methods.some((m) => m.name.toLowerCase().includes(q)))
      .slice(0, 250);
  }, [allDexClasses, dexClassFilter]);

  const activeDexClass = useMemo(() => {
    if (selectedDexClassName) {
      const exact = allDexClasses.find((c) => c.className === selectedDexClassName);
      if (exact) return exact;
    }
    const tracedName = trace?.candidates[0]?.className;
    if (tracedName) {
      const traced = allDexClasses.find((c) => c.className === tracedName);
      if (traced) return traced;
    }
    return allDexClasses[0] ?? null;
  }, [allDexClasses, selectedDexClassName, trace]);

  const filteredApkEntries = useMemo(() => {
    const q = entryFilter.trim().toLowerCase();
    const files = report.entries.filter((e) => !e.isDirectory);
    if (!q) return files.slice(0, 200);
    return files.filter((e) => e.path.toLowerCase().includes(q)).slice(0, 200);
  }, [report.entries, entryFilter]);

  const handleOpenApkEntry = async (entryPath: string) => {
    const reqId = ++entryLoadSeqRef.current;
    setSelectedEntryPath(entryPath);
    setEntryViewerState({ loading: true, error: null, data: null });
    try {
      const data = await api.readApkEntry(report.originalPath, entryPath);
      if (entryLoadSeqRef.current !== reqId) return;
      setEntryViewerState({ loading: false, error: null, data });
    } catch (err) {
      if (entryLoadSeqRef.current !== reqId) return;
      setEntryViewerState({
        loading: false,
        error: err instanceof Error ? err.message : 'Failed to extract APK entry',
        data: null,
      });
    }
  };

  const activeScreen = report.layouts[activeLayoutIdx] ?? null;
  const activeLayoutXml = activeScreen
    ? (layoutDrafts[activeScreen.layoutFile] ?? activeScreen.rawXml)
    : '';

  // Live parse the edited XML + live ARSC string overrides on every keystroke
  const parsedLive = useMemo(() => {
    if (!activeScreen) {
      return { rootNode: null, error: null, nodeCount: 0 };
    }
    const result = parseAndroidLayoutXml(activeLayoutXml, report.resources, resourceOverrides);
    if (result.rootNode) {
      lastValidTreeRef.current[activeScreen.layoutFile] = result.rootNode;
    }
    return result;
  }, [activeScreen, activeLayoutXml, report.resources, resourceOverrides]);

  const displayRootNode =
    parsedLive.rootNode ??
    (activeScreen ? lastValidTreeRef.current[activeScreen.layoutFile] ?? activeScreen.rootNode : null);

  const selectedNode = useMemo(
    () => findNodeInTree(displayRootNode, selectedNodeId),
    [displayRootNode, selectedNodeId],
  );

  // Extract live app label from edited Manifest XML so editing android:label reflects instantly in preview
  const liveAppLabel = useMemo(() => {
    const match = manifestDraft.match(/<application\b[^>]*?android:label="([^"]+)"/);
    return match?.[1] || report.manifest.appLabel;
  }, [manifestDraft, report.manifest.appLabel]);

  // Compute dirty changes across layouts, manifest, and ARSC
  const modifiedLayoutEntries = useMemo(() => {
    return report.layouts.filter((scr) => {
      const draft = layoutDrafts[scr.layoutFile];
      return draft !== undefined && draft !== scr.rawXml;
    });
  }, [report.layouts, layoutDrafts]);

  const manifestModified = manifestDraft !== report.manifest.rawDecodedXml;
  const resourceOverrideCount = Object.keys(resourceOverrides).length;
  const totalChanges = modifiedLayoutEntries.length + (manifestModified ? 1 : 0) + resourceOverrideCount;

  const activeXmlLineForSelected = useMemo(() => {
    if (!selectedNodeId || !activeLayoutXml) return null;
    return findNodeLineInXml(activeLayoutXml, selectedNodeId);
  }, [selectedNodeId, activeLayoutXml]);

  const activeDiff = useMemo(() => {
    if (!activeScreen) return { items: [], added: 0, removed: 0 };
    return computeSimpleLineDiff(activeScreen.rawXml, activeLayoutXml);
  }, [activeScreen, activeLayoutXml]);

  const highlightedXml = useMemo(() => {
    if (!showSyntaxHighlight || !activeLayoutXml || activeLayoutXml.length > 120_000) return null;
    if (!Prism.languages.markup) return null;
    try {
      return Prism.highlight(activeLayoutXml, Prism.languages.markup, 'markup');
    } catch {
      return null;
    }
  }, [showSyntaxHighlight, activeLayoutXml]);

  const handleSelectAndTraceNode = async (node: ApkLayoutNode) => {
    if (!activeScreen) return;
    setSelectedNodeId(node.id);
    setTracing(true);
    try {
      const res = await api.traceApkElement(report.id, activeScreen.layoutFile, node.id, report.originalPath);
      setTrace(res.trace);
    } catch {
      // Newly inserted live nodes won't exist in original cached APK tree yet — clear stale trace cleanly
      setTrace(null);
    } finally {
      setTracing(false);
    }
  };

  const updateActiveLayoutXml = (nextXml: string) => {
    if (!activeScreen) return;
    setLayoutDrafts((prev) => ({ ...prev, [activeScreen.layoutFile]: nextXml }));
  };

  const handleUpdateNodeAttr = (nodeId: string, attrName: string, attrValue: string) => {
    if (!activeScreen) return;
    const updated = updateNodeAttributeInXml(activeLayoutXml, nodeId, attrName, attrValue);
    updateActiveLayoutXml(updated);
  };

  const handleInsertWidget = (kind: QuickWidgetKind) => {
    if (!activeScreen) return;
    const nextXml = insertWidgetIntoLayoutXml(activeLayoutXml, kind, parsedLive.nodeCount + 1);
    updateActiveLayoutXml(nextXml);
    onNotify(`Inserted <${kind}> into ${activeScreen.screenName}.xml`);
  };

  const handleResetAll = () => {
    setLayoutDrafts({});
    setManifestDraft(report.manifest.rawDecodedXml);
    setResourceOverrides({});
    onNotify('Reset all live edits to original decoded APK state');
  };

  const handleRebuildWorkingCopy = async () => {
    if (totalChanges === 0) {
      onNotify('Make at least one live edit to Layout XML, Manifest, or ARSC strings before rebuilding.', 'error');
      return;
    }
    if (parsedLive.error) {
      onNotify(`Fix XML syntax error before rebuilding: ${parsedLive.error}`, 'error');
      return;
    }

    const modifications: { entryPath: string; content: string; encoding?: 'utf8' | 'axml' }[] = [];
    for (const scr of modifiedLayoutEntries) {
      modifications.push({
        entryPath: scr.layoutFile,
        content: layoutDrafts[scr.layoutFile],
        encoding: 'axml',
      });
    }
    if (manifestModified) {
      modifications.push({
        entryPath: 'AndroidManifest.xml',
        content: manifestDraft,
        encoding: 'axml',
      });
    }

    setRebuilding(true);
    try {
      const res = await api.repackageApk(
        report.id,
        modifications,
        'aimanager-dev-key',
        resourceOverrideCount > 0 ? resourceOverrides : undefined,
        report.originalPath,
      );
      setRebuildSummary(res);
      onWorkspaceMutated?.();
      onNotify(`Rebuilt & signed working-copy APK (${res.compiledEntries.length} compiled entries)`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Working-copy APK rebuild failed', 'error');
    } finally {
      setRebuilding(false);
    }
  };

  const xmlLines = activeLayoutXml.split('\n');

  return (
    <div className="space-y-4">
      {/* Top Action & Screen Switcher Bar */}
      <div className="bg-panel border border-slate-800 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="text-xs font-medium text-slate-400">Screens</span>
          <div className="flex flex-wrap items-center gap-1 p-0.5 bg-canvas border border-slate-800 rounded-lg">
            {report.layouts.map((scr, idx) => {
              const isDirty = layoutDrafts[scr.layoutFile] !== undefined && layoutDrafts[scr.layoutFile] !== scr.rawXml;
              return (
                <button
                  key={scr.layoutFile}
                  type="button"
                  onClick={() => {
                    setActiveLayoutIdx(idx);
                    setSelectedNodeId(null);
                    setTrace(null);
                  }}
                  className={`px-2.5 py-1 rounded-md text-xs font-mono whitespace-nowrap transition-colors ${
                    activeLayoutIdx === idx
                      ? 'bg-elevated text-cyan-300 font-medium'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {scr.screenName}
                  {isDirty ? ' *' : ''}
                </button>
              );
            })}
          </div>
          <span className="text-xs text-slate-500 font-mono">
            {totalChanges > 0
              ? `${totalChanges} unsaved edit${totalChanges === 1 ? '' : 's'}`
              : 'Original decoded state'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {totalChanges > 0 && (
            <button
              type="button"
              onClick={handleResetAll}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-elevated border border-slate-700 text-xs text-slate-200 hover:border-slate-500 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset Edits
            </button>
          )}
          <button
            type="button"
            disabled={rebuilding || totalChanges === 0 || Boolean(parsedLive.error)}
            onClick={handleRebuildWorkingCopy}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-cyan-500 text-slate-950 font-semibold text-xs hover:bg-cyan-400 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            {rebuilding ? 'Compiling AXML & Signing...' : 'Save & Rebuild APK'}
          </button>
        </div>
      </div>

      {/* Honest runtime note */}
      <div className="px-1 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
        <div className="flex items-center gap-2">
          <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span>
            Live preview renders decoded AXML layouts and ARSC strings from <span className="font-mono text-cyan-300">{report.fileName}</span> in real time. Native Android execution &amp; Logcat require an external ADB/emulator bridge.
          </span>
        </div>
      </div>

      {/* 3-Panel Studio Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* Panel A: Live Interactive App Preview */}
        <ApkLivePreviewPane
          appLabel={liveAppLabel}
          screenName={activeScreen?.screenName ?? 'No layouts'}
          linkedActivity={activeScreen?.linkedActivity ?? null}
          rootNode={displayRootNode}
          nodeCount={parsedLive.nodeCount}
          parseError={parsedLive.error}
          selectedNodeId={selectedNodeId}
          selectedNode={selectedNode}
          availableScreens={report.layouts.map((l) => ({ screenName: l.screenName, layoutFile: l.layoutFile }))}
          onSelectAndTraceNode={handleSelectAndTraceNode}
          onUpdateNodeAttr={handleUpdateNodeAttr}
          onNavigateScreen={(targetName) => {
            const nextIdx = report.layouts.findIndex((l) => l.screenName === targetName);
            if (nextIdx >= 0) {
              setActiveLayoutIdx(nextIdx);
              setSelectedNodeId(null);
              setTrace(null);
              onNotify(`Navigated preview to ${targetName}`);
            }
          }}
        />

        {/* Panel B: Live Code & Resource Editor */}
        <section className="xl:col-span-5 bg-panel border border-slate-800 rounded-xl flex flex-col overflow-hidden min-h-[620px]">
          <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-subtle">
            <div className="flex items-center gap-2">
              <Code2 className="w-4 h-4 text-cyan-400" />
              <h2 className="text-xs font-semibold text-slate-100">Live Code &amp; Resource Editor</h2>
            </div>

            <div className="flex flex-wrap items-center gap-1 text-[11px]">
              {[
                { id: 'layout', label: 'Layout XML' },
                { id: 'manifest', label: 'Manifest' },
                { id: 'smali', label: `Smali (${allDexClasses.length})` },
                { id: 'pseudo-java', label: 'Pseudo-Java' },
                { id: 'arsc', label: 'ARSC Strings' },
                { id: 'files', label: `APK Files (${report.entries.filter((e) => !e.isDirectory).length})` },
                { id: 'diff', label: `Diff${activeDiff.added + activeDiff.removed > 0 ? ` (${activeDiff.added + activeDiff.removed})` : ''}` },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setPanelBTab(tab.id as typeof panelBTab)}
                  className={`px-2 py-1 rounded whitespace-nowrap transition-colors ${
                    panelBTab === tab.id ? 'bg-elevated text-cyan-300 font-medium' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {/* Empty Layout XML fallback (Compose, Flutter, Capacitor, or obfuscated res/ paths) */}
          {panelBTab === 'layout' && !activeScreen && (
            <div className="flex-1 p-6 flex flex-col items-center justify-center text-center space-y-3 bg-canvas">
              <p className="text-sm font-medium text-slate-200">
                No standard <span className="font-mono text-cyan-300">res/layout/*.xml</span> screens found in this APK.
              </p>
              <p className="text-xs text-slate-400 max-w-md">
                Modern Compose, Flutter, Capacitor, React Native, or R8-shrunk APKs store UI logic in DEX classes, Manifest, or <span className="font-mono">assets/</span> / <span className="font-mono">res/</span> entries. Inspect its live code directly below:
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setPanelBTab('manifest')}
                  className="px-3 py-1.5 rounded-lg bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400"
                >
                  Open AndroidManifest.xml
                </button>
                <button
                  type="button"
                  onClick={() => setPanelBTab('smali')}
                  className="px-3 py-1.5 rounded-lg bg-elevated border border-slate-700 text-xs text-slate-200 hover:border-cyan-500/50"
                >
                  Browse DEX / Smali ({allDexClasses.length})
                </button>
                <button
                  type="button"
                  onClick={() => setPanelBTab('files')}
                  className="px-3 py-1.5 rounded-lg bg-elevated border border-slate-700 text-xs text-slate-200 hover:border-cyan-500/50"
                >
                  Browse All APK Files
                </button>
              </div>
            </div>
          )}

          {/* Tab: Live Layout XML Editor */}
          {panelBTab === 'layout' && activeScreen && (
            <div className="flex-1 flex flex-col min-h-0">
              {/* Quick Insert Widget Toolbar */}
              <div className="px-3 py-2 border-b border-slate-800/80 bg-editor-bar flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-slate-500 font-mono">{activeScreen.layoutFile}</span>
                  {activeXmlLineForSelected && (
                    <span className="text-cyan-400 font-mono">· Line {activeXmlLineForSelected}</span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {(['Button', 'TextView', 'EditText', 'Switch'] as QuickWidgetKind[]).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => handleInsertWidget(kind)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-canvas border border-slate-700/80 text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300 whitespace-nowrap"
                    >
                      <Plus className="w-2.5 h-2.5" />
                      {kind}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setShowSyntaxHighlight((v) => !v)}
                    className={`px-2 py-0.5 rounded border whitespace-nowrap ${
                      showSyntaxHighlight
                        ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-300'
                        : 'bg-canvas border-slate-700/80 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {showSyntaxHighlight ? 'Edit Mode' : 'Highlight'}
                  </button>
                </div>
              </div>

              {/* Validation Warning Strip */}
              {parsedLive.error && (
                <div className="px-3 py-2 bg-rose-950/30 border-b border-rose-500/40 text-xs text-rose-300 font-mono">
                  XML Syntax Error: {parsedLive.error}
                </div>
              )}

              {/* Editor or Highlighted View */}
              {showSyntaxHighlight && highlightedXml ? (
                <div className="flex-1 overflow-auto bg-canvas p-3">
                  <pre className="font-mono text-xs leading-6 whitespace-pre overflow-x-auto">
                    <code dangerouslySetInnerHTML={{ __html: highlightedXml }} />
                  </pre>
                </div>
              ) : (
                <div className="flex-1 flex bg-canvas overflow-auto min-h-[460px] max-h-[600px]">
                  <div className="py-3 px-2.5 text-right select-none font-mono text-[11px] text-slate-600 border-r border-slate-800/70 leading-6 shrink-0">
                    {xmlLines.map((_, i) => (
                      <div
                        key={i}
                        className={activeXmlLineForSelected === i + 1 ? 'text-cyan-400 font-semibold' : ''}
                      >
                        {i + 1}
                      </div>
                    ))}
                  </div>
                  <textarea
                    aria-label="Live Layout XML Code Editor"
                    spellCheck={false}
                    value={activeLayoutXml}
                    onChange={(e) => updateActiveLayoutXml(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Tab') {
                        e.preventDefault();
                        const el = e.currentTarget;
                        const start = el.selectionStart;
                        const end = el.selectionEnd;
                        const next = `${activeLayoutXml.slice(0, start)}  ${activeLayoutXml.slice(end)}`;
                        updateActiveLayoutXml(next);
                        requestAnimationFrame(() => {
                          el.selectionStart = el.selectionEnd = start + 2;
                        });
                      }
                    }}
                    className="flex-1 min-w-0 p-3 bg-transparent text-slate-100 font-mono text-xs leading-6 resize-none focus:outline-none whitespace-pre overflow-x-auto"
                  />
                </div>
              )}
            </div>
          )}

          {/* Tab: Live ARSC Resource Editor */}
          {panelBTab === 'arsc' && (
            <div className="flex-1 flex flex-col min-h-0">
              <div className="p-3 border-b border-slate-800 flex items-center justify-between gap-2 bg-editor-bar">
                <input
                  type="text"
                  aria-label="Filter ARSC resources"
                  value={arscSearch}
                  onChange={(e) => setArscSearch(e.target.value)}
                  placeholder="Filter strings, IDs, or values..."
                  className="flex-1 px-2.5 py-1.5 rounded bg-canvas border border-slate-700 text-xs text-slate-200"
                />
                <span className="text-[11px] font-mono text-slate-500 shrink-0">
                  {report.resources.length} entries
                </span>
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-slate-800/70 max-h-[540px]">
                {report.resources
                  .filter(
                    (r) =>
                      !arscSearch ||
                      r.name.toLowerCase().includes(arscSearch.toLowerCase()) ||
                      r.value.toLowerCase().includes(arscSearch.toLowerCase()) ||
                      r.idHex.toLowerCase().includes(arscSearch.toLowerCase()),
                  )
                  .map((r) => {
                    const key = `${r.type}/${r.name}`;
                    const currentVal = resourceOverrides[key] ?? resourceOverrides[r.idHex.toLowerCase()] ?? r.value;
                    const isEdited = currentVal !== r.value;
                    return (
                      <div key={`${r.idHex}_${r.name}`} className="p-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                          <span className="text-cyan-300 truncate">
                            @{r.type}/{r.name}
                          </span>
                          <span className="text-slate-500 shrink-0">
                            {r.idHex} {isEdited ? '· modified' : ''}
                          </span>
                        </div>
                        <input
                          type="text"
                          aria-label={`Edit resource ${r.name}`}
                          value={currentVal}
                          onChange={(e) => {
                            const val = e.target.value;
                            setResourceOverrides((prev) => {
                              const next = { ...prev };
                              if (val === r.value) {
                                delete next[key];
                                delete next[r.idHex.toLowerCase()];
                              } else {
                                next[key] = val;
                              }
                              return next;
                            });
                          }}
                          className="w-full px-2.5 py-1.5 rounded bg-canvas border border-slate-700 text-xs font-mono text-slate-100"
                        />
                      </div>
                    );
                  })}
              </div>
            </div>
          )}

          {/* Tab: Live AndroidManifest.xml Editor */}
          {panelBTab === 'manifest' && (
            <div className="flex-1 flex flex-col min-h-0">
              <div className="px-3 py-2 border-b border-slate-800 bg-editor-bar flex items-center justify-between text-[11px] font-mono text-slate-400">
                <span>AndroidManifest.xml (compiles to Binary AXML on rebuild)</span>
                {manifestModified && <span className="text-cyan-400">Modified</span>}
              </div>
              <textarea
                aria-label="Live AndroidManifest XML Editor"
                spellCheck={false}
                value={manifestDraft}
                onChange={(e) => setManifestDraft(e.target.value)}
                className="flex-1 p-3 bg-canvas text-slate-100 font-mono text-xs leading-6 resize-none focus:outline-none min-h-[460px] max-h-[600px] whitespace-pre"
              />
            </div>
          )}

          {/* Tab: Reconstructed Smali / Pseudo-Java with searchable DEX Class Picker */}
          {(panelBTab === 'smali' || panelBTab === 'pseudo-java') && (
            <div className="flex-1 flex flex-col min-h-0">
              <div className="p-2.5 border-b border-slate-800 bg-editor-bar flex flex-wrap items-center gap-2 text-[11px]">
                <input
                  type="text"
                  aria-label="Filter DEX classes or methods"
                  value={dexClassFilter}
                  onChange={(e) => setDexClassFilter(e.target.value)}
                  placeholder="Search DEX classes or methods..."
                  className="flex-1 min-w-[140px] px-2.5 py-1 rounded bg-canvas border border-slate-700 text-xs text-slate-200"
                />
                <select
                  aria-label="Select DEX class"
                  value={activeDexClass?.className ?? ''}
                  onChange={(e) => setSelectedDexClassName(e.target.value)}
                  className="max-w-[260px] px-2 py-1 rounded bg-canvas border border-slate-700 text-xs font-mono text-cyan-300 truncate"
                >
                  {filteredDexClasses.length === 0 ? (
                    <option value="">No matching DEX classes</option>
                  ) : (
                    filteredDexClasses.map((cls) => (
                      <option key={`${cls.dexName}:${cls.className}`} value={cls.className}>
                        {cls.className} ({cls.methods.length}m)
                      </option>
                    ))
                  )}
                </select>
              </div>
              <pre className="p-3 text-[11px] font-mono text-slate-200 bg-canvas overflow-auto leading-6 flex-1 max-h-[540px]">
                {panelBTab === 'smali'
                  ? activeDexClass?.reconstructedSmali ??
                    trace?.candidates[0]?.smaliSnippet ??
                    'No DEX bytecode classes were found in this APK.'
                  : activeDexClass?.reconstructedPseudoJava ??
                    trace?.candidates[0]?.pseudoJavaSnippet ??
                    'No DEX bytecode classes were found in this APK.'}
              </pre>
            </div>
          )}

          {/* Tab: Live APK Files & Decoded Source Browser */}
          {panelBTab === 'files' && (
            <div className="flex-1 flex flex-col min-h-0">
              <div className="p-2.5 border-b border-slate-800 bg-editor-bar flex items-center gap-2">
                <input
                  type="text"
                  aria-label="Filter files inside APK"
                  value={entryFilter}
                  onChange={(e) => setEntryFilter(e.target.value)}
                  placeholder="Filter APK entries (e.g. assets/, res/, AndroidManifest.xml, .js, .xml)..."
                  className="flex-1 px-2.5 py-1.5 rounded bg-canvas border border-slate-700 text-xs text-slate-200"
                />
                <span className="text-[11px] font-mono text-slate-500 shrink-0">
                  {filteredApkEntries.length} shown
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-12 flex-1 min-h-[460px] max-h-[560px] divide-y md:divide-y-0 md:divide-x divide-slate-800">
                <div className="md:col-span-5 overflow-y-auto divide-y divide-slate-800/60 bg-panel">
                  {filteredApkEntries.map((entry) => {
                    const active = selectedEntryPath === entry.path;
                    return (
                      <button
                        key={entry.path}
                        type="button"
                        onClick={() => void handleOpenApkEntry(entry.path)}
                        className={`w-full px-3 py-2 text-left text-xs transition-colors ${
                          active ? 'bg-cyan-500/15 text-cyan-200' : 'text-slate-300 hover:bg-elevated/60'
                        }`}
                      >
                        <div className="font-mono text-[11px] truncate">{entry.path}</div>
                        <div className="font-mono text-[10px] text-slate-500">{formatBytes(entry.size)}</div>
                      </button>
                    );
                  })}
                </div>
                <div className="md:col-span-7 flex flex-col min-h-0 bg-canvas overflow-hidden">
                  {entryViewerState.loading ? (
                    <div className="p-4 text-xs text-cyan-300 font-mono">Extracting &amp; decoding {selectedEntryPath}...</div>
                  ) : entryViewerState.error ? (
                    <div className="p-4 text-xs text-rose-300 font-mono">{entryViewerState.error}</div>
                  ) : entryViewerState.data ? (
                    <>
                      <div className="px-3 py-2 border-b border-slate-800 bg-editor-bar flex items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                        <span className="truncate text-cyan-300">{entryViewerState.data.entryPath}</span>
                        <span className="shrink-0">
                          {entryViewerState.data.decodedFromAxml
                            ? 'Decoded AXML'
                            : entryViewerState.data.isBinary
                              ? 'Hex Preview'
                              : 'Source Text'}{' '}
                          · {formatBytes(entryViewerState.data.size)}
                        </span>
                      </div>
                      <pre className="flex-1 p-3 overflow-auto font-mono text-[11px] text-slate-200 leading-5 whitespace-pre">
                        {entryViewerState.data.content}
                      </pre>
                    </>
                  ) : (
                    <div className="p-4 text-xs text-slate-500">
                      Select any file on the left to extract and inspect its live code (Binary XML files are decoded automatically).
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Tab: Live Unified Diff */}
          {panelBTab === 'diff' && (
            <div className="flex-1 flex flex-col min-h-0">
              <div className="px-3 py-2 border-b border-slate-800 bg-editor-bar flex items-center justify-between text-[11px] font-mono">
                <span className="text-slate-300 inline-flex items-center gap-1.5">
                  <GitCompare className="w-3.5 h-3.5 text-cyan-400" />
                  {activeScreen?.layoutFile}
                </span>
                <span className="text-slate-400">
                  <span className="text-emerald-400">+{activeDiff.added}</span> ·{' '}
                  <span className="text-rose-400">-{activeDiff.removed}</span>
                </span>
              </div>
              <div className="flex-1 overflow-auto bg-canvas p-3 font-mono text-[11px] leading-5 max-h-[540px]">
                {activeDiff.added === 0 && activeDiff.removed === 0 ? (
                  <p className="text-slate-500 p-2">
                    No edits yet on {activeScreen?.screenName}.xml. Edit the Layout XML or use the Quick Inspector to see live line changes here.
                  </p>
                ) : (
                  activeDiff.items.map((item, idx) => (
                    <div
                      key={idx}
                      className={`px-2 whitespace-pre ${
                        item.kind === 'added'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : item.kind === 'removed'
                            ? 'bg-rose-500/15 text-rose-300'
                            : 'text-slate-400'
                      }`}
                    >
                      {item.kind === 'added' ? '+ ' : item.kind === 'removed' ? '- ' : '  '}
                      {item.text}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </section>

        {/* Panel C: Tap-to-Code Trace, Rebuild Verification & AI Debugger */}
        <section className="xl:col-span-3 bg-panel border border-slate-800 rounded-xl flex flex-col overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center gap-2 bg-subtle">
            <Sparkles className="w-4 h-4 text-cyan-400" />
            <h2 className="text-xs font-semibold text-slate-100">Trace &amp; AI Debugger</h2>
          </div>

          <div className="p-4 flex-1 space-y-4 text-xs overflow-y-auto max-h-[620px]">
            {/* Verified Rebuild Output Card */}
            {rebuildSummary && (
              <div className="p-3 rounded-lg bg-emerald-950/20 border border-emerald-500/40 space-y-2">
                <p className="font-semibold text-emerald-300 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  Working-Copy APK Rebuilt
                </p>
                <p className="font-mono text-[11px] text-slate-200 break-all">{rebuildSummary.outputPath}</p>
                <p className="font-mono text-[11px] text-slate-400">
                  {formatBytes(rebuildSummary.size)} · SHA-256 {rebuildSummary.sha256.slice(0, 12)}...
                </p>
                <ul className="list-disc pl-4 text-[11px] font-mono text-slate-300 space-y-0.5">
                  {rebuildSummary.compiledEntries.map((entry) => (
                    <li key={entry}>{entry}</li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={() => onLoadApkPath(rebuildSummary.outputPath)}
                  className="w-full py-1.5 px-3 rounded-md bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 font-medium hover:bg-emerald-500/30"
                >
                  Load Rebuilt APK
                </button>
              </div>
            )}

            {tracing ? (
              <p className="text-xs text-cyan-300">Tracing element across AXML, ARSC, and DEX tables...</p>
            ) : trace ? (
              <>
                <div className="space-y-1.5">
                  <p className="font-medium text-slate-200">Evidence-Backed Trace Chain</p>
                  {trace.chain.map((step, i) => (
                    <div
                      key={step.stage}
                      className="px-2.5 py-2 rounded-lg bg-canvas border border-slate-800 space-y-0.5 overflow-hidden"
                    >
                      <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                        <span className="text-slate-500 truncate">
                          {i + 1}. {step.stage}
                        </span>
                        <span
                          className={`shrink-0 ${
                            step.status === 'verified'
                              ? 'text-emerald-400'
                              : step.status === 'candidate'
                                ? 'text-cyan-400'
                                : 'text-amber-400'
                          }`}
                        >
                          {step.status}
                        </span>
                      </div>
                      <p className="font-mono text-[11px] text-slate-100 truncate" title={step.label}>
                        {step.label}
                      </p>
                      <p className="font-mono text-[10px] text-slate-400 truncate" title={step.detail}>
                        {step.detail}
                      </p>
                    </div>
                  ))}
                </div>

                <div className="space-y-2">
                  <p className="font-medium text-slate-200">Candidate DEX Methods ({trace.candidates.length})</p>
                  {trace.candidates.length === 0 ? (
                    <p className="text-amber-300">No static DEX method matched with high evidence.</p>
                  ) : (
                    trace.candidates.map((cand) => (
                      <div
                        key={`${cand.className}.${cand.methodName}`}
                        className="p-2.5 rounded-lg bg-canvas border border-slate-800 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedDexClassName(cand.className);
                              setPanelBTab('smali');
                            }}
                            className="font-mono text-cyan-300 hover:underline truncate text-left"
                          >
                            {cand.methodName}()
                          </button>
                          <span className="font-mono text-[11px] text-emerald-400 shrink-0">{cand.confidence}</span>
                        </div>
                        <p className="font-mono text-[10px] text-slate-400 truncate">{cand.className}</p>
                        <ul className="list-disc pl-4 space-y-0.5 text-[10px] text-slate-400 break-words">
                          {cand.evidence.map((ev, idx) => (
                            <li key={idx} className="break-all">
                              {ev}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))
                  )}
                </div>

                {trace.unresolvedRelationships.length > 0 && (
                  <div className="p-3 rounded-lg bg-amber-950/20 border border-amber-500/30 space-y-1">
                    <p className="font-medium text-amber-300 flex items-center gap-1.5">
                      <ShieldAlert className="w-3.5 h-3.5" />
                      Unresolved Relationships
                    </p>
                    {trace.unresolvedRelationships.map((u, i) => (
                      <p key={i} className="text-[11px] text-amber-200/80">
                        {u}
                      </p>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() =>
                    onAskAiAboutTrace(
                      `Analyze the traced Android UI element "${trace.selectedElement.text ?? trace.selectedElement.resourceId}" (${trace.selectedElement.viewClass}) in APK ${report.fileName} (${report.manifest.packageName}), layout ${trace.layoutFile}. Top DEX candidate: ${trace.candidates[0] ? `${trace.candidates[0].className}.${trace.candidates[0].methodName}` : 'Unresolved'}. Explain what this control triggers and suggest safe reverse-engineering modifications.`,
                    )
                  }
                  className="w-full py-2 px-3 rounded-lg bg-cyan-500 text-slate-950 font-semibold hover:bg-cyan-400 transition-colors"
                >
                  Ask Gemini to Explain &amp; Audit Trace
                </button>
              </>
            ) : (
              <div className="space-y-3 text-slate-400">
                <p>
                  Tap any control in <strong>Live App Preview</strong> to trace it to its Layout XML line, ARSC resource, and DEX/Smali handler—or edit the XML directly to see instant visual updates.
                </p>
                <div className="p-3 rounded-lg bg-canvas border border-slate-800 space-y-1.5">
                  <p className="text-slate-200 font-medium flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-cyan-400" />
                    Logcat &amp; Device Runtime
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Not connected. Attach an authorized Android emulator or ADB bridge for native runtime execution and live Logcat streaming.
                  </p>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
