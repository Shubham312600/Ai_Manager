import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Prism, ensurePrismLanguagesLoaded } from '../utils/prismSetup';
import {
  Binary,
  Code2,
  Eye,
  FileCode2,
  Folder,
  GitCompare,
  Layers,
  Play,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import type { DetectedRuntime, ExecutionResult, FileEntry } from '../types/workstation';
import { detectLanguageByFilename, mergeRuntimesWithRegistry } from '../data/languageRegistry';
import { api, formatBytes, getWorkstationMode, resolveApiUrl } from '../services/api';
import { localWorkstation } from '../services/localWorkstation';

interface OpenTab {
  path: string;
  name: string;
  content: string;
  savedContent: string;
  lineEnding: 'LF' | 'CRLF';
  size: number;
  isBinary: boolean;
}

interface CodeStudioViewProps {
  initialFilePath: string | null;
  initialMode: 'editor' | 'preview' | 'hex' | 'compare' | 'registry';
  runtimes: DetectedRuntime[];
  onActiveFileChange: (path: string | null) => void;
  onAskAiAboutFile: (path: string) => void;
  onWorkspaceMutated?: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export const CodeStudioView: React.FC<CodeStudioViewProps> = ({
  initialFilePath,
  initialMode,
  runtimes,
  onActiveFileChange,
  onAskAiAboutFile,
  onWorkspaceMutated,
  onNotify,
}) => {
  const [subMode, setSubMode] = useState<'editor' | 'preview' | 'hex' | 'compare' | 'registry'>(initialMode);
  const [explorerDir, setExplorerDir] = useState('projects');
  const [explorerEntries, setExplorerEntries] = useState<FileEntry[]>([]);
  const [tabs, setTabs] = useState<OpenTab[]>([]);
  const [activeTabPath, setActiveTabPath] = useState<string | null>(null);

  // Find & Replace
  const [showFind, setShowFind] = useState(false);
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [useRegex, setUseRegex] = useState(false);

  // Live preview
  const [previewRefreshKey, setPreviewRefreshKey] = useState(0);

  // Execution console output
  const [running, setRunning] = useState(false);
  const [lastRun, setLastRun] = useState<ExecutionResult | null>(null);

  // Hex editor state
  const [hexPath, setHexPath] = useState<string>('');
  const [hexData, setHexData] = useState<{ totalSize: number; offset: number; bytes: number[] } | null>(null);
  const [hexOffsetInput, setHexOffsetInput] = useState('0');
  const [committedHexTarget, setCommittedHexTarget] = useState<{ path: string; offset: number } | null>(null);
  const [selectedByteIdx, setSelectedByteIdx] = useState<number | null>(null);
  const [byteEditHex, setByteEditHex] = useState('');

  // Diff compare state
  const [compareLeft, setCompareLeft] = useState('');
  const [compareRight, setCompareRight] = useState('');
  const [diffOutput, setDiffOutput] = useState<string | null>(null);

  // Registry filter
  const [registryFilter, setRegistryFilter] = useState('');

  const loadExplorer = useCallback(async (dir: string) => {
    try {
      const res = await api.listFiles(dir === '/' ? '' : dir);
      setExplorerDir(res.path);
      setExplorerEntries(res.entries);
    } catch {
      // ignore if folder deleted
    }
  }, []);

  const openFileTab = useCallback(
    async (filePath: string) => {
      const existing = tabs.find((t) => t.path === filePath);
      if (existing) {
        setActiveTabPath(filePath);
        onActiveFileChange(filePath);
        return;
      }
      try {
        const res = await api.readFile(filePath);
        if (res.isBinary) {
          setHexPath(filePath);
          setHexOffsetInput('0');
          setCommittedHexTarget({ path: filePath, offset: 0 });
          setSubMode('hex');
          onNotify(`"${filePath}" is binary — opened in Hex Editor.`);
          return;
        }
        const tab: OpenTab = {
          path: res.path,
          name: res.path.split('/').pop() || res.path,
          content: res.content,
          savedContent: res.content,
          lineEnding: res.lineEnding,
          size: res.size,
          isBinary: false,
        };
        setTabs((prev) => (prev.some((t) => t.path === tab.path) ? prev : [...prev, tab]));
        setActiveTabPath(tab.path);
        onActiveFileChange(tab.path);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Failed to open file', 'error');
      }
    },
    [tabs, onActiveFileChange, onNotify],
  );

  useEffect(() => {
    loadExplorer('projects');
  }, [loadExplorer]);

  useEffect(() => {
    if (initialFilePath) {
      if (initialMode === 'hex') {
        setHexPath(initialFilePath);
        setHexOffsetInput('0');
        setCommittedHexTarget({ path: initialFilePath, offset: 0 });
        setSubMode('hex');
      } else {
        setSubMode(initialMode);
        openFileTab(initialFilePath);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFilePath, initialMode]);

  const loadHexSlice = useCallback(
    async (targetPath: string, offset: number) => {
      try {
        const res = await api.readHex(targetPath, offset, 512);
        setHexData({ totalSize: res.totalSize, offset: res.offset, bytes: res.bytes });
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Failed to read binary bytes', 'error');
      }
    },
    [onNotify],
  );

  useEffect(() => {
    if (subMode === 'hex' && committedHexTarget?.path) {
      setSelectedByteIdx(null);
      void loadHexSlice(committedHexTarget.path, committedHexTarget.offset);
    }
  }, [subMode, committedHexTarget, loadHexSlice]);

  const activeTab = useMemo(() => tabs.find((t) => t.path === activeTabPath) ?? null, [tabs, activeTabPath]);
  const activeLang = useMemo(
    () => (activeTab ? detectLanguageByFilename(activeTab.name, runtimes) : null),
    [activeTab, runtimes],
  );
  const fullRegistry = useMemo(() => mergeRuntimesWithRegistry(runtimes), [runtimes]);

  const [prismReady, setPrismReady] = useState(false);

  useEffect(() => {
    let active = true;
    ensurePrismLanguagesLoaded().then(() => {
      if (active) setPrismReady(true);
    });
    return () => {
      active = false;
    };
  }, []);

  const highlightedHtml = useMemo(() => {
    if (!activeTab || !activeLang || !activeLang.syntaxHighlighting) return null;
    if (activeTab.content.length > 200_000) return null;
    const grammar = Prism.languages[activeLang.prismGrammar];
    if (!grammar) return null;
    try {
      return Prism.highlight(activeTab.content, grammar, activeLang.prismGrammar);
    } catch {
      return null;
    }
  }, [activeTab, activeLang, prismReady]);

  const updateActiveContent = (nextContent: string) => {
    if (!activeTab) return;
    setTabs((prev) => prev.map((t) => (t.path === activeTab.path ? { ...t, content: nextContent } : t)));
  };

  const handleSave = useCallback(async () => {
    if (!activeTab) return;
    try {
      const normalized =
        activeTab.lineEnding === 'CRLF'
          ? activeTab.content.replace(/\r?\n/g, '\r\n')
          : activeTab.content.replace(/\r\n/g, '\n');
      const res = await api.writeFile(activeTab.path, normalized);
      setTabs((prev) =>
        prev.map((t) => (t.path === activeTab.path ? { ...t, content: normalized, savedContent: normalized, size: res.size } : t)),
      );
      setPreviewRefreshKey((k) => k + 1);
      onWorkspaceMutated?.();
      onNotify(`Saved ${activeTab.name}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Save failed', 'error');
    }
  }, [activeTab, onNotify, onWorkspaceMutated]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && subMode === 'editor' && activeTab) {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [subMode, activeTab, handleSave]);

  const handleFormat = () => {
    if (!activeTab) return;
    if (activeTab.name.endsWith('.json')) {
      try {
        const formatted = JSON.stringify(JSON.parse(activeTab.content), null, 2);
        updateActiveContent(formatted);
        onNotify('Formatted JSON');
      } catch (err) {
        onNotify(`Invalid JSON: ${err instanceof Error ? err.message : 'parse error'}`, 'error');
      }
    } else {
      const cleaned = activeTab.content
        .split(/\r?\n/)
        .map((l) => l.replace(/[ \t]+$/, ''))
        .join('\n');
      updateActiveContent(cleaned);
      onNotify('Trimmed trailing whitespace');
    }
  };

  const handleReplaceAll = () => {
    if (!activeTab || !findText) return;
    try {
      const next = useRegex
        ? activeTab.content.replace(new RegExp(findText, 'g'), replaceText)
        : activeTab.content.split(findText).join(replaceText);
      updateActiveContent(next);
      onNotify('Applied replacements in editor buffer');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Invalid regex', 'error');
    }
  };

  const handleRunActive = async () => {
    if (!activeTab) return;
    if (activeTab.content !== activeTab.savedContent) {
      await handleSave();
    }
    setRunning(true);
    try {
      const res = await api.executeFile(activeTab.path);
      setLastRun(res.result);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Execution failed', 'error');
    } finally {
      setRunning(false);
    }
  };

  const handleHexPatch = async () => {
    if (selectedByteIdx === null || !hexData) return;
    const val = parseInt(byteEditHex.trim(), 16);
    if (Number.isNaN(val) || val < 0 || val > 255) {
      onNotify('Enter a valid hex byte from 00 to FF', 'error');
      return;
    }
    try {
      await api.patchHex(hexPath, hexData.offset + selectedByteIdx, [val]);
      onNotify(`Patched offset 0x${(hexData.offset + selectedByteIdx).toString(16).toUpperCase()} to 0x${val.toString(16).padStart(2, '0').toUpperCase()}`);
      loadHexSlice(hexPath, hexData.offset);
      setSelectedByteIdx(null);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Byte patch failed', 'error');
    }
  };

  const handleCompare = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await api.compareFiles(compareLeft, compareRight);
      setDiffOutput(res.unifiedDiff);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Comparison failed', 'error');
    }
  };

  const previewTargetPath = useMemo(() => {
    if (!activeTab) return null;
    if (activeTab.name.endsWith('.html') || activeTab.name.endsWith('.htm')) {
      return activeTab.path;
    }
    const projectMatch = activeTab.path.match(/^(projects\/[^/]+)\/.+\.(css|js|mjs|svg)$/i);
    if (projectMatch) {
      return `${projectMatch[1]}/index.html`;
    }
    return null;
  }, [activeTab]);

  const isLocalMode = getWorkstationMode() === 'local';

  const localPreviewHtml = useMemo(() => {
    if (!isLocalMode || !previewTargetPath) return null;
    // Reference previewRefreshKey so Reload Preview recomputes
    void previewRefreshKey;
    return localWorkstation.buildLocalPreviewHtml(previewTargetPath);
  }, [isLocalMode, previewTargetPath, previewRefreshKey]);

  const previewUrl = useMemo(() => {
    if (isLocalMode || !previewTargetPath) return null;
    return resolveApiUrl(`/api/preview/${previewTargetPath}?v=${previewRefreshKey}`);
  }, [isLocalMode, previewTargetPath, previewRefreshKey]);

  const lines = activeTab ? activeTab.content.split(/\r?\n/) : [];

  return (
    <div className="h-full flex flex-col min-w-0 max-w-full overflow-x-hidden">
      {/* Studio Sub-Navigation Strip */}
      <div className="px-4 sm:px-5 py-2.5 border-b border-slate-800/80 bg-subtle flex flex-wrap items-center justify-between gap-3 max-w-full">
        <div className="flex items-center gap-1 p-0.5 bg-canvas border border-slate-800 rounded-lg overflow-x-auto max-w-full">
          {[
            { id: 'editor', label: 'Code Editor', icon: Code2 },
            { id: 'preview', label: 'Live Preview', icon: Eye },
            { id: 'hex', label: 'Hex Editor', icon: Binary },
            { id: 'compare', label: 'Diff Compare', icon: GitCompare },
            { id: 'registry', label: 'Language Registry', icon: Layers },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSubMode(item.id as typeof subMode)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                  subMode === item.id ? 'bg-elevated text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        {activeTab && subMode === 'editor' && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => setShowFind(!showFind)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-elevated border border-slate-700/70 text-slate-200 hover:border-cyan-500/50"
            >
              <Search className="w-3.5 h-3.5" />
              Find
            </button>
            <button
              type="button"
              onClick={handleFormat}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-elevated border border-slate-700/70 text-slate-200 hover:border-cyan-500/50"
            >
              <Wand2 className="w-3.5 h-3.5" />
              Format
            </button>
            <button
              type="button"
              onClick={() => onAskAiAboutFile(activeTab.path)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-elevated border border-slate-700/70 text-cyan-300 hover:border-cyan-500/50"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Audit with Gemini
            </button>
            {activeLang?.executable && (
              <button
                type="button"
                disabled={running}
                onClick={handleRunActive}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/30 disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" />
                {running ? 'Running...' : 'Run'}
              </button>
            )}
            <button
              type="button"
              onClick={handleSave}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500 text-slate-950 font-semibold hover:bg-cyan-400"
            >
              <Save className="w-3.5 h-3.5" />
              Save
            </button>
          </div>
        )}
      </div>

      {/* Mode 1: Code Editor */}
      {subMode === 'editor' && (
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-[600px]">
          {/* Left File Explorer */}
          <aside className="lg:col-span-3 xl:col-span-2 border-b lg:border-b-0 lg:border-r border-slate-800/80 bg-editor-bar flex flex-col max-h-52 lg:max-h-none min-w-0">
            <div className="px-3 py-2.5 border-b border-slate-800/80 flex items-center justify-between gap-2 text-xs">
              <span className="font-mono text-slate-300 truncate">{explorerDir}</span>
              <button
                type="button"
                onClick={() => {
                  const parts = explorerDir.split('/').filter(Boolean);
                  parts.pop();
                  loadExplorer(parts.join('/'));
                }}
                className="text-cyan-400 hover:underline shrink-0"
              >
                Up
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
              {explorerEntries.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => (entry.isDirectory ? loadExplorer(entry.path) : openFileTab(entry.path))}
                  className={`w-full px-2.5 py-1.5 rounded-md flex items-center gap-2 text-left text-xs transition-colors ${
                    activeTabPath === entry.path
                      ? 'bg-cyan-500/15 text-cyan-200'
                      : 'text-slate-300 hover:bg-elevated/60'
                  }`}
                >
                  {entry.isDirectory ? (
                    <Folder className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                  ) : (
                    <FileCode2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  )}
                  <span className="truncate">{entry.name}</span>
                </button>
              ))}
            </div>
          </aside>

          {/* Main Editor Surface */}
          <div className="lg:col-span-9 xl:col-span-10 flex flex-col bg-canvas min-w-0">
            {/* Tabs Row */}
            <div className="flex items-center overflow-x-auto border-b border-slate-800/80 bg-subtle max-w-full">
              {tabs.map((tab) => {
                const dirty = tab.content !== tab.savedContent;
                return (
                  <div
                    key={tab.path}
                    className={`flex items-center border-r border-slate-800/80 text-xs whitespace-nowrap shrink-0 ${
                      activeTabPath === tab.path ? 'bg-canvas text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTabPath(tab.path);
                        onActiveFileChange(tab.path);
                      }}
                      className="px-3 py-2 font-mono text-left"
                    >
                      {tab.name}
                      {dirty ? ' *' : ''}
                    </button>
                    <button
                      type="button"
                      aria-label={`Close ${tab.name}`}
                      onClick={() => {
                        const remaining = tabs.filter((t) => t.path !== tab.path);
                        setTabs(remaining);
                        if (activeTabPath === tab.path) {
                          const nextPath = remaining[0]?.path ?? null;
                          setActiveTabPath(nextPath);
                          onActiveFileChange(nextPath);
                        }
                      }}
                      className="pr-2.5 pl-0.5 py-2 text-slate-500 hover:text-slate-200"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Find / Replace Strip */}
            {showFind && (
              <div className="px-4 py-2 border-b border-slate-800 bg-panel flex flex-wrap items-center gap-2 text-xs">
                <input
                  type="text"
                  aria-label="Find text"
                  value={findText}
                  onChange={(e) => setFindText(e.target.value)}
                  placeholder="Find..."
                  className="px-2.5 py-1 rounded bg-canvas border border-slate-700 text-slate-200 w-44"
                />
                <input
                  type="text"
                  aria-label="Replace text"
                  value={replaceText}
                  onChange={(e) => setReplaceText(e.target.value)}
                  placeholder="Replace with..."
                  className="px-2.5 py-1 rounded bg-canvas border border-slate-700 text-slate-200 w-44"
                />
                <label className="inline-flex items-center gap-1.5 text-slate-300">
                  <input type="checkbox" checked={useRegex} onChange={(e) => setUseRegex(e.target.checked)} />
                  Regex
                </label>
                <button
                  type="button"
                  onClick={handleReplaceAll}
                  className="px-3 py-1 rounded bg-cyan-500 text-slate-950 font-medium"
                >
                  Replace All
                </button>
              </div>
            )}

            {/* Editor Split: Editable Code + Highlighted View */}
            {activeTab ? (
              <div className="flex-1 flex flex-col min-h-0">
                <div className="px-4 py-1.5 border-b border-slate-800/70 bg-editor-bar flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                  <span>
                    {activeTab.path} · {activeLang?.name} · {lines.length} lines · {formatBytes(activeTab.size)} ·{' '}
                    {activeTab.lineEnding}
                  </span>
                  <span className="text-slate-500">{activeLang?.runtimeNote}</span>
                </div>
                <div className="flex-1 grid grid-cols-1 xl:grid-cols-2 min-h-[420px]">
                  <div className="flex border-r border-slate-800/70 bg-canvas overflow-auto">
                    <div className="py-3 px-2.5 text-right select-none font-mono text-xs text-slate-600 border-r border-slate-800/60 leading-6">
                      {lines.map((_, i) => (
                        <div key={i}>{i + 1}</div>
                      ))}
                    </div>
                    <textarea
                      aria-label={`Code editor for ${activeTab.name}`}
                      spellCheck={false}
                      value={activeTab.content}
                      onChange={(e) => updateActiveContent(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Tab') {
                          e.preventDefault();
                          const el = e.currentTarget;
                          const start = el.selectionStart;
                          const end = el.selectionEnd;
                          const next = `${activeTab.content.slice(0, start)}  ${activeTab.content.slice(end)}`;
                          updateActiveContent(next);
                          requestAnimationFrame(() => {
                            el.selectionStart = el.selectionEnd = start + 2;
                          });
                        }
                      }}
                      className="flex-1 p-3 bg-transparent text-slate-100 font-mono text-xs leading-6 resize-none focus:outline-none min-h-[420px] whitespace-pre"
                    />
                  </div>
                  <div className="hidden xl:block overflow-auto bg-editor-gutter p-3">
                    <p className="text-[11px] text-slate-500 mb-2">Syntax Highlighted View ({activeLang?.prismGrammar})</p>
                    {highlightedHtml ? (
                      <pre className="font-mono text-xs leading-6 whitespace-pre overflow-x-auto">
                        <code dangerouslySetInnerHTML={{ __html: highlightedHtml }} />
                      </pre>
                    ) : (
                      <pre className="font-mono text-xs leading-6 text-slate-300 whitespace-pre">{activeTab.content}</pre>
                    )}
                  </div>
                </div>

                {/* Output Console when script ran */}
                {lastRun && (
                  <div className="border-t border-slate-800 bg-editor-bar p-4 space-y-2 max-h-52 overflow-y-auto">
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span className="text-slate-300">
                        {lastRun.command} · {lastRun.runtime} · {lastRun.durationMs}ms
                      </span>
                      <span className={lastRun.exitCode === 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        Exit {lastRun.exitCode}
                      </span>
                    </div>
                    {lastRun.stdout && (
                      <pre className="text-xs font-mono text-slate-200 bg-canvas border border-slate-800 rounded p-2.5 whitespace-pre-wrap">
                        {lastRun.stdout}
                      </pre>
                    )}
                    {lastRun.stderr && (
                      <pre className="text-xs font-mono text-rose-300 bg-rose-950/20 border border-rose-500/30 rounded p-2.5 whitespace-pre-wrap">
                        {lastRun.stderr}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex-1 flex items-center justify-center text-sm text-slate-500">
                Select a file from the left tree to edit.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Mode 2: Live Web Preview */}
      {subMode === 'preview' && (
        <div className="p-6 max-w-[1440px] mx-auto w-full space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-slate-100">Live Preview Engine</h2>
              <p className="text-xs text-slate-400">
                Status:{' '}
                <span
                  className={
                    localPreviewHtml || previewUrl
                      ? 'text-emerald-400 font-mono font-semibold'
                      : 'text-amber-400 font-mono font-semibold'
                  }
                >
                  {localPreviewHtml
                    ? 'LIVE (On-Device Sandbox)'
                    : previewUrl
                      ? 'LIVE (Web Sandbox)'
                      : 'NOT SUPPORTED for active file type'}
                </span>
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPreviewRefreshKey((k) => k + 1)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-elevated border border-slate-700 text-xs text-slate-200 hover:border-cyan-500/50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Reload Preview
            </button>
          </div>
          {localPreviewHtml ? (
            <div className="bg-panel border border-slate-800 rounded-xl overflow-hidden h-[560px]">
              <iframe
                key={previewRefreshKey}
                title="AI Manager Live Web Preview"
                srcDoc={localPreviewHtml}
                sandbox="allow-scripts allow-forms"
                className="w-full h-full bg-canvas"
              />
            </div>
          ) : previewUrl ? (
            <div className="bg-panel border border-slate-800 rounded-xl overflow-hidden h-[560px]">
              <iframe
                title="AI Manager Live Web Preview"
                src={previewUrl}
                sandbox="allow-scripts allow-forms"
                className="w-full h-full bg-canvas"
              />
            </div>
          ) : (
            <div className="bg-panel border border-slate-800 rounded-xl p-8 text-sm text-slate-400 space-y-2">
              <p className="text-slate-200 font-medium">Live Preview Unavailable for Active File</p>
              <p>
                Open an HTML, CSS, or JavaScript file from a web project in your workspace for live browser preview. For Android APKs, use <strong>APK Explorer</strong> to inspect decoded layouts.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Mode 3: Hex & Binary Editor */}
      {subMode === 'hex' && (
        <div className="p-6 max-w-[1440px] mx-auto w-full space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold text-slate-100">Hex &amp; Binary Inspector</h2>
              <p className="text-xs text-slate-400 font-mono">
                {hexPath} {hexData ? `· ${formatBytes(hexData.totalSize)} total · showing ${hexData.bytes.length} bytes` : ''}
              </p>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const trimmed = hexPath.trim();
                if (!trimmed) return;
                const off = Math.max(0, Number(hexOffsetInput) || 0);
                setCommittedHexTarget({ path: trimmed, offset: off });
                setSelectedByteIdx(null);
                void loadHexSlice(trimmed, off);
              }}
              className="flex flex-wrap items-center gap-2 text-xs w-full sm:w-auto"
            >
              <input
                type="text"
                aria-label="Binary file workspace path"
                value={hexPath}
                onChange={(e) => setHexPath(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg bg-panel border border-slate-800 font-mono text-slate-200 w-full sm:w-64 min-w-0"
              />
              <input
                type="number"
                aria-label="Jump to byte offset"
                min={0}
                step={16}
                value={hexOffsetInput}
                onChange={(e) => setHexOffsetInput(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg bg-panel border border-slate-800 font-mono text-slate-200 w-28"
                placeholder="Offset"
              />
              <button
                type="submit"
                className="px-3 py-1.5 rounded-lg bg-cyan-500 text-slate-950 font-semibold whitespace-nowrap"
              >
                Load Bytes
              </button>
            </form>
          </div>

          {selectedByteIdx !== null && hexData && (
            <div className="bg-panel border border-cyan-500/40 rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
              <span className="font-mono text-slate-200">
                Offset 0x{(hexData.offset + selectedByteIdx).toString(16).padStart(8, '0').toUpperCase()} · Binary:{' '}
                {hexData.bytes[selectedByteIdx].toString(2).padStart(8, '0')}
              </span>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  aria-label="New hex byte value"
                  maxLength={2}
                  value={byteEditHex}
                  onChange={(e) => setByteEditHex(e.target.value)}
                  className="w-16 px-2 py-1 rounded bg-canvas border border-slate-700 font-mono uppercase text-cyan-300"
                />
                <button
                  type="button"
                  onClick={handleHexPatch}
                  className="px-3 py-1 rounded bg-cyan-500 text-slate-950 font-semibold"
                >
                  Write Byte
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedByteIdx(null)}
                  className="px-2 py-1 text-slate-400 hover:text-slate-200"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {hexData && (
            <div className="bg-panel border border-slate-800 rounded-xl p-4 overflow-x-auto font-mono text-xs">
              <div className="grid grid-cols-[90px_1fr_160px] gap-4 text-slate-500 border-b border-slate-800 pb-2 mb-2 min-w-[680px]">
                <span>Offset</span>
                <span>00 01 02 03 04 05 06 07  08 09 0A 0B 0C 0D 0E 0F</span>
                <span>ASCII</span>
              </div>
              <div className="space-y-1 min-w-[680px]">
                {Array.from({ length: Math.ceil(hexData.bytes.length / 16) }).map((_, rowIdx) => {
                  const rowOffset = hexData.offset + rowIdx * 16;
                  const slice = hexData.bytes.slice(rowIdx * 16, rowIdx * 16 + 16);
                  return (
                    <div key={rowOffset} className="grid grid-cols-[90px_1fr_160px] gap-4 items-center">
                      <span className="text-slate-500">{rowOffset.toString(16).padStart(8, '0').toUpperCase()}</span>
                      <div className="flex flex-wrap gap-1.5">
                        {slice.map((b, i) => {
                          const globalIdx = rowIdx * 16 + i;
                          const hexStr = b.toString(16).padStart(2, '0').toUpperCase();
                          return (
                            <button
                              key={globalIdx}
                              type="button"
                              onClick={() => {
                                setSelectedByteIdx(globalIdx);
                                setByteEditHex(hexStr);
                              }}
                              className={`px-1 rounded transition-colors ${
                                selectedByteIdx === globalIdx
                                  ? 'bg-cyan-500 text-slate-950 font-semibold'
                                  : 'text-slate-200 hover:bg-slate-800'
                              }`}
                            >
                              {hexStr}
                            </button>
                          );
                        })}
                      </div>
                      <span className="text-cyan-300/80 tracking-wider">
                        {slice.map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.')).join('')}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Mode 4: File Comparison */}
      {subMode === 'compare' && (
        <div className="p-6 max-w-[1440px] mx-auto w-full space-y-4">
          <form onSubmit={handleCompare} className="bg-panel border border-slate-800 rounded-xl p-4 flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[220px] space-y-1">
              <label htmlFor="cmp-left" className="text-xs text-slate-400 block">
                Original / Left File
              </label>
              <input
                id="cmp-left"
                type="text"
                value={compareLeft}
                onChange={(e) => setCompareLeft(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg bg-canvas border border-slate-700 font-mono text-xs text-slate-200"
              />
            </div>
            <div className="flex-1 min-w-[220px] space-y-1">
              <label htmlFor="cmp-right" className="text-xs text-slate-400 block">
                Modified / Right File
              </label>
              <input
                id="cmp-right"
                type="text"
                value={compareRight}
                onChange={(e) => setCompareRight(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg bg-canvas border border-slate-700 font-mono text-xs text-slate-200"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2 rounded-lg bg-cyan-500 text-slate-950 font-semibold text-xs hover:bg-cyan-400"
            >
              Compare Files
            </button>
          </form>
          {diffOutput !== null && (
            <pre className="bg-panel border border-slate-800 rounded-xl p-4 font-mono text-xs overflow-x-auto leading-6">
              {diffOutput.split('\n').map((line, idx) => (
                <div
                  key={idx}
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
          )}
        </div>
      )}

      {/* Mode 5: Honest Language Capability Registry */}
      {subMode === 'registry' && (
        <div className="p-6 max-w-[1440px] mx-auto w-full space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-slate-100">Language Capability Registry</h2>
              <p className="text-xs text-slate-400">
                Real capability matrix dynamically synced with runtimes detected on this server host.
              </p>
            </div>
            <input
              type="text"
              aria-label="Filter languages"
              value={registryFilter}
              onChange={(e) => setRegistryFilter(e.target.value)}
              placeholder="Filter by language or category..."
              className="px-3 py-1.5 rounded-lg bg-panel border border-slate-800 text-xs text-slate-200 w-full sm:w-64"
            />
          </div>
          <div className="bg-panel border border-slate-800 rounded-xl overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-subtle border-b border-slate-800 text-slate-400">
                <tr>
                  <th className="py-3 px-4 font-medium">Language</th>
                  <th className="py-3 px-3 font-medium">Category</th>
                  <th className="py-3 px-3 font-medium">Syntax</th>
                  <th className="py-3 px-3 font-medium">Execute</th>
                  <th className="py-3 px-3 font-medium">Preview</th>
                  <th className="py-3 px-4 font-medium">Host Capability Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {fullRegistry
                  .filter(
                    (l) =>
                      !registryFilter ||
                      l.name.toLowerCase().includes(registryFilter.toLowerCase()) ||
                      l.category.toLowerCase().includes(registryFilter.toLowerCase()),
                  )
                  .map((lang) => (
                    <tr key={lang.id} className="hover:bg-elevated/40">
                      <td className="py-2.5 px-4 font-medium text-slate-100">
                        {lang.name}
                        <span className="block text-[11px] font-mono text-slate-500">{lang.extensions.join(', ')}</span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-300">{lang.category}</td>
                      <td className="py-2.5 px-3 font-mono text-emerald-400">{lang.syntaxHighlighting ? 'Yes' : 'No'}</td>
                      <td className={`py-2.5 px-3 font-mono ${lang.executable ? 'text-emerald-400' : 'text-slate-500'}`}>
                        {lang.executable ? 'Live' : 'No'}
                      </td>
                      <td className={`py-2.5 px-3 font-mono ${lang.livePreview ? 'text-cyan-400' : 'text-slate-500'}`}>
                        {lang.livePreview ? 'Live' : 'No'}
                      </td>
                      <td className="py-2.5 px-4 text-slate-400">{lang.runtimeNote}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
