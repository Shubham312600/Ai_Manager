import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Code2,
  Crosshair,
  FileCode2,
  KeyRound,
  Layers,
  Package,
  ShieldAlert,
  Smartphone,
  Sparkles,
  Upload,
} from 'lucide-react';
import type { ApkAnalysisReport, ApkLayoutNode, TapToCodeTrace } from '../types/workstation';
import { api, formatBytes } from '../services/api';

interface ApkStudioViewProps {
  mode: 'workshop' | 'explorer';
  initialApkPath: string | null;
  onModeSwitch: (mode: 'workshop' | 'explorer') => void;
  onOpenInHex: (path: string) => void;
  onAskAiAboutTrace: (prompt: string) => void;
  onWorkspaceMutated?: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export const ApkStudioView: React.FC<ApkStudioViewProps> = ({
  mode,
  initialApkPath,
  onModeSwitch,
  onOpenInHex,
  onAskAiAboutTrace,
  onWorkspaceMutated,
  onNotify,
}) => {
  const [apkList, setApkList] = useState<{ path: string; name: string; size: number; modifiedAt: string }[]>([]);
  const [report, setReport] = useState<ApkAnalysisReport | null>(null);
  const [loading, setLoading] = useState(false);

  // Workshop sub-tabs
  const [workshopTab, setWorkshopTab] = useState<'overview' | 'manifest' | 'dex' | 'resources' | 'repackage'>('overview');
  const [selectedDexClass, setSelectedDexClass] = useState<string | null>(null);
  const [dexCodeFormat, setDexCodeFormat] = useState<'smali' | 'pseudo-java'>('smali');
  const [dexSearch, setDexSearch] = useState('');

  // Explorer 3-panel state
  const [activeLayoutIdx, setActiveLayoutIdx] = useState(0);
  const [selectedNode, setSelectedNode] = useState<ApkLayoutNode | null>(null);
  const [trace, setTrace] = useState<TapToCodeTrace | null>(null);
  const [tracing, setTracing] = useState(false);
  const [panelBTab, setPanelBTab] = useState<'layout' | 'smali' | 'pseudo-java' | 'arsc'>('layout');

  // Repackage / Dev Signing state
  const [modEntryPath, setModEntryPath] = useState('assets/config.json');
  const [modEntryContent, setModEntryContent] = useState('{\n  "environment": "rebuilt-dev",\n  "debugTrace": true\n}');
  const [signerAlias, setSignerAlias] = useState('aimanager-dev-key');
  const [repackageResult, setRepackageResult] = useState<{
    outputPath: string;
    sha256: string;
    size: number;
    signedWith: string;
    originalPreserved: string;
    warnings: string[];
  } | null>(null);

  const loadApks = useCallback(async () => {
    try {
      const res = await api.listApks();
      setApkList(res.apks);
      return res.apks;
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to list APKs', 'error');
      return [];
    }
  }, [onNotify]);

  const inspectApk = useCallback(
    async (apkPath: string) => {
      setLoading(true);
      setTrace(null);
      setSelectedNode(null);
      try {
        const res = await api.analyzeApk(apkPath);
        setReport(res.report);
        setActiveLayoutIdx(0);
        const firstClass = res.report.dexFiles[0]?.classes[0]?.className ?? null;
        setSelectedDexClass(firstClass);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'APK binary analysis failed', 'error');
      } finally {
        setLoading(false);
      }
    },
    [onNotify],
  );

  useEffect(() => {
    loadApks().then((list) => {
      const target = initialApkPath || list[0]?.path;
      if (target) inspectApk(target);
    });
  }, [initialApkPath, loadApks, inspectApk]);

  const handleUploadApk = async (file: File) => {
    setLoading(true);
    try {
      const res = await api.uploadApk(file);
      setReport(res.report);
      setTrace(null);
      setSelectedNode(null);
      await loadApks();
      onWorkspaceMutated?.();
      onNotify(`Imported and analyzed ${file.name}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'APK upload failed', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleTraceNode = async (node: ApkLayoutNode) => {
    if (!report) return;
    const screen = report.layouts[activeLayoutIdx];
    if (!screen) return;
    setSelectedNode(node);
    setTracing(true);
    try {
      const res = await api.traceApkElement(report.id, screen.layoutFile, node.id);
      setTrace(res.trace);
      if (res.trace.candidates.length > 0) {
        setPanelBTab('smali');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Tap-to-Code trace failed', 'error');
    } finally {
      setTracing(false);
    }
  };

  const handleRepackage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!report) return;
    try {
      const res = await api.repackageApk(
        report.id,
        [{ entryPath: modEntryPath.trim(), content: modEntryContent }],
        signerAlias.trim() || 'aimanager-dev-key',
      );
      setRepackageResult(res);
      await loadApks();
      onWorkspaceMutated?.();
      onNotify(`Rebuilt signed working copy at ${res.outputPath}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Repackaging failed', 'error');
    }
  };

  const activeScreen = report?.layouts[activeLayoutIdx] ?? null;

  const renderInteractiveNode = (node: ApkLayoutNode): React.ReactNode => {
    const isSelected = selectedNode?.id === node.id;
    const isContainer = /Layout|ScrollView|CardView/i.test(node.viewClass);

    if (isContainer) {
      return (
        <div
          key={node.id}
          className={`space-y-3 p-3 rounded-lg border transition-colors ${
            isSelected ? 'border-cyan-400 bg-cyan-500/8' : 'border-slate-700/70 bg-[#0B1324]'
          }`}
        >
          <button
            type="button"
            onClick={() => setSelectedNode(node)}
            className="text-[10px] font-mono text-slate-400 hover:text-cyan-300 block"
          >
            {node.viewClass} {node.resourceId ? `· ${node.resourceId}` : ''}
          </button>
          {node.children.map((child) => renderInteractiveNode(child))}
        </div>
      );
    }

    if (node.viewClass.includes('Button')) {
      return (
        <button
          key={node.id}
          type="button"
          onClick={() => handleTraceNode(node)}
          className={`w-full px-3.5 py-2.5 rounded-lg text-left text-xs font-medium transition-all border ${
            isSelected
              ? 'bg-cyan-500/20 border-cyan-400 text-cyan-100 ring-2 ring-cyan-400/40'
              : 'bg-[#152238] border-slate-700/80 text-slate-100 hover:border-cyan-500/60'
          }`}
        >
          <span className="block font-semibold">{node.text || node.resourceId || 'Button'}</span>
          <span className="block text-[10px] font-mono text-slate-400 mt-0.5">
            {node.viewClass} · {node.resourceId ?? node.id}
          </span>
        </button>
      );
    }

    if (node.viewClass.includes('EditText')) {
      return (
        <button
          key={node.id}
          type="button"
          onClick={() => handleTraceNode(node)}
          className={`w-full px-3 py-2 rounded-lg text-left text-xs font-mono border transition-colors ${
            isSelected
              ? 'bg-cyan-500/15 border-cyan-400 text-cyan-100'
              : 'bg-[#070D19] border-slate-700 text-slate-400 hover:border-cyan-500/50'
          }`}
        >
          {node.hint || node.text || 'Text Input'}
        </button>
      );
    }

    return (
      <button
        key={node.id}
        type="button"
        onClick={() => handleTraceNode(node)}
        className={`w-full px-2.5 py-2 rounded-md text-left border transition-colors ${
          isSelected
            ? 'bg-cyan-500/15 border-cyan-400 text-cyan-100'
            : 'border-transparent hover:border-slate-700 text-slate-200'
        }`}
      >
        <span className="block text-sm font-semibold">{node.text || node.viewClass}</span>
        <span className="block text-[10px] font-mono text-slate-500">{node.resourceId ?? node.viewClass}</span>
      </button>
    );
  };

  return (
    <div className="p-6 max-w-[1540px] mx-auto space-y-5">
      {/* Header Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-3">
            <h1 className="text-xl font-bold text-slate-50">
              {mode === 'explorer' ? 'APK Interactive Explorer & Tap-to-Code Studio' : 'APK Workshop'}
            </h1>
          </div>
          <p className="text-xs text-slate-400">
            Real binary ZIP, AXML, ARSC, and DEX parsing. Original APKs are preserved read-only; edits run on isolated working copies.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="Select imported APK"
            value={report?.originalPath ?? ''}
            onChange={(e) => inspectApk(e.target.value)}
            className="px-3 py-1.5 rounded-lg bg-[#0E172A] border border-slate-800 text-xs font-mono text-slate-200"
          >
            {apkList.map((a) => (
              <option key={a.path} value={a.path}>
                {a.name} ({formatBytes(a.size)})
              </option>
            ))}
          </select>

          <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#152238] border border-slate-700 text-xs font-medium text-slate-100 hover:border-cyan-500/50 cursor-pointer whitespace-nowrap">
            <Upload className="w-3.5 h-3.5 text-cyan-400" />
            Import APK
            <input
              type="file"
              accept=".apk,.apks,.xapk,.zip"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleUploadApk(f);
                e.target.value = '';
              }}
            />
          </label>

          <div className="flex items-center p-0.5 bg-[#0E172A] border border-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => onModeSwitch('workshop')}
              className={`px-3 py-1 rounded-md text-xs font-medium ${
                mode === 'workshop' ? 'bg-[#152238] text-cyan-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              APK Workshop
            </button>
            <button
              type="button"
              onClick={() => onModeSwitch('explorer')}
              className={`px-3 py-1 rounded-md text-xs font-medium ${
                mode === 'explorer' ? 'bg-[#152238] text-cyan-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              3-Panel Tap-to-Code
            </button>
          </div>
        </div>
      </div>

      {loading && <div className="p-8 text-sm text-slate-400">Parsing binary APK structures (AXML, ARSC, DEX)...</div>}

      {!loading && report && mode === 'workshop' && (
        <div className="space-y-5">
          {/* Metadata Summary Row */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="bg-[#0E172A] border border-slate-800 rounded-xl p-4">
              <p className="text-[11px] text-slate-400">Package Name</p>
              <p className="text-sm font-mono font-semibold text-cyan-300 truncate mt-1">{report.manifest.packageName}</p>
            </div>
            <div className="bg-[#0E172A] border border-slate-800 rounded-xl p-4">
              <p className="text-[11px] text-slate-400">Version / SDK</p>
              <p className="text-sm font-mono font-semibold text-slate-100 mt-1">
                v{report.manifest.versionName} ({report.manifest.versionCode}) · SDK {report.manifest.minSdkVersion}–
                {report.manifest.targetSdkVersion}
              </p>
            </div>
            <div className="bg-[#0E172A] border border-slate-800 rounded-xl p-4">
              <p className="text-[11px] text-slate-400">DEX Classes &amp; Methods</p>
              <p className="text-sm font-mono font-semibold text-slate-100 mt-1">
                {report.dexFiles.reduce((s, d) => s + d.classCount, 0)} classes ·{' '}
                {report.dexFiles.reduce((s, d) => s + d.methodCount, 0)} methods
              </p>
            </div>
            <div className="bg-[#0E172A] border border-slate-800 rounded-xl p-4">
              <p className="text-[11px] text-slate-400">ARSC Resources / Layouts</p>
              <p className="text-sm font-mono font-semibold text-slate-100 mt-1">
                {report.resources.length} entries · {report.layouts.length} screens
              </p>
            </div>
            <div className="bg-[#0E172A] border border-slate-800 rounded-xl p-4">
              <p className="text-[11px] text-slate-400">Signature</p>
              <p className={`text-sm font-semibold mt-1 ${report.certificate.present ? 'text-emerald-400' : 'text-amber-400'}`}>
                {report.certificate.present ? 'Signed (META-INF)' : 'Unsigned / v2+'}
              </p>
            </div>
          </div>

          {/* Workshop Sub-Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: 'overview', label: 'Overview & Cert' },
                { id: 'manifest', label: 'Decoded Manifest (AXML)' },
                { id: 'dex', label: 'DEX & Smali Browser' },
                { id: 'resources', label: 'ARSC Resources' },
                { id: 'repackage', label: 'Rebuild & Dev Sign' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setWorkshopTab(tab.id as typeof workshopTab)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                    workshopTab === tab.id ? 'bg-[#152238] text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => onOpenInHex(report.originalPath)}
              className="text-xs font-mono text-cyan-400 hover:underline"
            >
              Inspect Raw APK Bytes in Hex Editor
            </button>
          </div>

          {/* Tab: Overview */}
          {workshopTab === 'overview' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <div className="bg-[#0E172A] border border-slate-800 rounded-xl p-5 space-y-4">
                <h2 className="text-sm font-semibold text-slate-100">Components &amp; Permissions</h2>
                <div className="space-y-3 text-xs">
                  <div>
                    <p className="text-slate-400 mb-1">Activities ({report.manifest.activities.length})</p>
                    <ul className="space-y-1 font-mono text-slate-200">
                      {report.manifest.activities.map((a) => (
                        <li key={a.name}>
                          {a.name} {a.isLauncher ? '· LAUNCHER' : ''} {a.exported ? '· exported' : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <p className="text-slate-400 mb-1">Permissions ({report.manifest.permissions.length})</p>
                    <ul className="space-y-1 font-mono text-slate-300">
                      {report.manifest.permissions.map((p) => (
                        <li key={p}>{p}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <p className="text-slate-400 mb-1">Services ({report.manifest.services.length})</p>
                    <p className="font-mono text-slate-300">{report.manifest.services.join(', ') || 'None declared'}</p>
                  </div>
                </div>
              </div>

              <div className="bg-[#0E172A] border border-slate-800 rounded-xl p-5 space-y-4">
                <div className="flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-cyan-400" />
                  <h2 className="text-sm font-semibold text-slate-100">Certificate &amp; Honest Analysis Disclosures</h2>
                </div>
                <div className="text-xs space-y-2">
                  <p className="text-slate-300">
                    <span className="text-slate-500">Scheme:</span> {report.certificate.signatureScheme}
                  </p>
                  {report.certificate.sha256Fingerprint && (
                    <p className="font-mono text-[11px] text-cyan-300 break-all">
                      SHA-256: {report.certificate.sha256Fingerprint}
                    </p>
                  )}
                  <p className="text-amber-300/90">{report.certificate.note}</p>
                </div>
                <div className="border-t border-slate-800 pt-3 space-y-1.5">
                  <p className="text-xs font-medium text-slate-300">Analysis Boundaries &amp; Disclosures</p>
                  <ul className="list-disc pl-4 space-y-1 text-xs text-slate-400">
                    {report.limitations.map((lim, i) => (
                      <li key={i}>{lim}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          )}

          {/* Tab: Decoded AXML Manifest */}
          {workshopTab === 'manifest' && (
            <div className="bg-[#0E172A] border border-slate-800 rounded-xl overflow-hidden">
              <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between text-xs">
                <span className="font-mono text-slate-300">
                  AndroidManifest.xml · Source: {report.manifest.sourceKind === 'decoded-axml' ? 'Decoded Binary AXML' : 'Plain XML'}
                </span>
                <span className="font-mono text-slate-500">SHA-256: {report.sha256.slice(0, 16)}...</span>
              </div>
              <pre className="p-4 text-xs font-mono text-slate-200 overflow-x-auto leading-6 max-h-[540px]">
                {report.manifest.rawDecodedXml}
              </pre>
            </div>
          )}

          {/* Tab: DEX & Smali Browser */}
          {workshopTab === 'dex' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-4 bg-[#0E172A] border border-slate-800 rounded-xl overflow-hidden flex flex-col max-h-[540px]">
                <div className="p-3 border-b border-slate-800">
                  <input
                    type="text"
                    aria-label="Search DEX classes"
                    value={dexSearch}
                    onChange={(e) => setDexSearch(e.target.value)}
                    placeholder="Filter classes or methods..."
                    className="w-full px-2.5 py-1.5 rounded bg-[#070D19] border border-slate-700 text-xs text-slate-200"
                  />
                </div>
                <div className="flex-1 overflow-y-auto divide-y divide-slate-800/60">
                  {report.dexFiles.flatMap((dex) =>
                    dex.classes
                      .filter(
                        (c) =>
                          !dexSearch ||
                          c.className.toLowerCase().includes(dexSearch.toLowerCase()) ||
                          c.methods.some((m) => m.name.toLowerCase().includes(dexSearch.toLowerCase())),
                      )
                      .map((cls) => (
                        <button
                          key={`${dex.name}:${cls.className}`}
                          type="button"
                          onClick={() => setSelectedDexClass(cls.className)}
                          className={`w-full px-3.5 py-2.5 text-left transition-colors ${
                            selectedDexClass === cls.className ? 'bg-cyan-500/15' : 'hover:bg-[#152238]/60'
                          }`}
                        >
                          <p className="text-xs font-mono text-slate-100 truncate">{cls.className}</p>
                          <p className="text-[11px] font-mono text-slate-500">
                            {dex.name} (v{dex.version}) · {cls.methods.length} methods · {cls.fields.length} fields
                          </p>
                        </button>
                      )),
                  )}
                </div>
              </div>

              <div className="lg:col-span-8 bg-[#0E172A] border border-slate-800 rounded-xl overflow-hidden flex flex-col max-h-[540px]">
                {(() => {
                  const cls = report.dexFiles.flatMap((d) => d.classes).find((c) => c.className === selectedDexClass);
                  if (!cls) return <div className="p-6 text-xs text-slate-500">Select a DEX class to inspect.</div>;
                  return (
                    <>
                      <div className="px-4 py-2.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-mono text-cyan-300">{cls.className}</span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setDexCodeFormat('smali')}
                            className={`px-2.5 py-1 rounded text-xs ${
                              dexCodeFormat === 'smali' ? 'bg-[#152238] text-cyan-300' : 'text-slate-400'
                            }`}
                          >
                            Reconstructed Smali
                          </button>
                          <button
                            type="button"
                            onClick={() => setDexCodeFormat('pseudo-java')}
                            className={`px-2.5 py-1 rounded text-xs ${
                              dexCodeFormat === 'pseudo-java' ? 'bg-[#152238] text-cyan-300' : 'text-slate-400'
                            }`}
                          >
                            Reconstructed Pseudo-Java
                          </button>
                        </div>
                      </div>
                      <pre className="p-4 text-xs font-mono text-slate-200 overflow-auto leading-6 flex-1">
                        {dexCodeFormat === 'smali' ? cls.reconstructedSmali : cls.reconstructedPseudoJava}
                      </pre>
                    </>
                  );
                })()}
              </div>
            </div>
          )}

          {/* Tab: ARSC Resources */}
          {workshopTab === 'resources' && (
            <div className="bg-[#0E172A] border border-slate-800 rounded-xl overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0B1324] border-b border-slate-800 text-slate-400">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">Resource ID</th>
                    <th className="py-2.5 px-3 font-medium">Type</th>
                    <th className="py-2.5 px-3 font-medium">Name</th>
                    <th className="py-2.5 px-4 font-medium">Decoded Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono">
                  {report.resources.map((r) => (
                    <tr key={`${r.idHex}_${r.name}`} className="hover:bg-[#152238]/40">
                      <td className="py-2 px-4 text-cyan-300">{r.idHex}</td>
                      <td className="py-2 px-3 text-slate-400">{r.type}</td>
                      <td className="py-2 px-3 text-slate-100">{r.name}</td>
                      <td className="py-2 px-4 text-slate-300">{r.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Tab: Working-Copy Repackage & Dev Signing */}
          {workshopTab === 'repackage' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <form onSubmit={handleRepackage} className="bg-[#0E172A] border border-slate-800 rounded-xl p-5 space-y-4">
                <h2 className="text-sm font-semibold text-slate-100">Modify Asset &amp; Rebuild Working-Copy APK</h2>
                <p className="text-xs text-amber-300/90">
                  Original APK (<span className="font-mono">{report.originalPath}</span>) is never overwritten. Modifying entries invalidates the original signature and signs the working copy with a generated 2048-bit RSA dev key.
                </p>
                <div className="space-y-1">
                  <label htmlFor="apk-entry-path" className="text-xs text-slate-400 block">
                    Target Entry Path Inside APK
                  </label>
                  <input
                    id="apk-entry-path"
                    type="text"
                    value={modEntryPath}
                    onChange={(e) => setModEntryPath(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#070D19] border border-slate-700 font-mono text-xs text-slate-100"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="apk-entry-content" className="text-xs text-slate-400 block">
                    Replacement UTF-8 Content
                  </label>
                  <textarea
                    id="apk-entry-content"
                    rows={6}
                    value={modEntryContent}
                    onChange={(e) => setModEntryContent(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#070D19] border border-slate-700 font-mono text-xs text-slate-100"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="apk-signer-alias" className="text-xs text-slate-400 block">
                    Authorized Dev Signer Alias
                  </label>
                  <input
                    id="apk-signer-alias"
                    type="text"
                    value={signerAlias}
                    onChange={(e) => setSignerAlias(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#070D19] border border-slate-700 font-mono text-xs text-slate-100"
                  />
                </div>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-cyan-500 text-slate-950 font-semibold text-xs hover:bg-cyan-400"
                >
                  Rebuild &amp; Sign Working Copy
                </button>
              </form>

              <div className="bg-[#0E172A] border border-slate-800 rounded-xl p-5 space-y-3">
                <h2 className="text-sm font-semibold text-slate-100">Repackage Verification Output</h2>
                {repackageResult ? (
                  <div className="space-y-2.5 text-xs">
                    <p className="text-emerald-400 font-medium">Working-copy APK rebuilt and signed successfully.</p>
                    <p className="font-mono text-slate-200">Output: {repackageResult.outputPath}</p>
                    <p className="font-mono text-slate-400">Size: {formatBytes(repackageResult.size)}</p>
                    <p className="font-mono text-[11px] text-cyan-300 break-all">SHA-256: {repackageResult.sha256}</p>
                    <p className="text-slate-300">Signed with: {repackageResult.signedWith}</p>
                    <p className="text-slate-400">Original preserved untouched: {repackageResult.originalPreserved}</p>
                    <ul className="list-disc pl-4 space-y-1 text-amber-300/90 pt-2">
                      {repackageResult.warnings.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">
                    Submit a working-copy modification on the left to generate a verified repackaged and dev-signed APK artifact.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================================================================== */}
      {/* THREE-PANEL INTERACTIVE APK EXPLORER & TAP-TO-CODE STUDIO            */}
      {/* ==================================================================== */}
      {!loading && report && mode === 'explorer' && (
        <div className="space-y-4">
          <div className="bg-[#0E172A] border border-slate-800 rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-slate-300">
              <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>
                Interactive Layout Renderer parses real binary AXML layouts from <span className="font-mono text-cyan-300">{report.fileName}</span>. Native Android OS execution &amp; Logcat require an external ADB/emulator bridge (Not Connected).
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {report.layouts.map((scr, idx) => (
                <button
                  key={scr.layoutFile}
                  type="button"
                  onClick={() => {
                    setActiveLayoutIdx(idx);
                    setSelectedNode(null);
                    setTrace(null);
                  }}
                  className={`px-2.5 py-1 rounded text-xs font-mono ${
                    activeLayoutIdx === idx ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {scr.screenName}
                </button>
              ))}
            </div>
          </div>

          {/* 3-Panel Grid */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
            {/* Panel A: Interactive Decoded APK Screen */}
            <section className="xl:col-span-4 bg-[#0E172A] border border-slate-800 rounded-xl flex flex-col overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between bg-[#0B1324]">
                <div className="flex items-center gap-2">
                  <Smartphone className="w-4 h-4 text-cyan-400" />
                  <h2 className="text-xs font-semibold text-slate-100">Panel A · Decoded Layout Viewport</h2>
                </div>
                <span className="text-[11px] font-mono text-slate-400">{activeScreen?.screenName ?? 'No layouts'}</span>
              </div>

              <div className="p-4 flex-1 flex flex-col items-center justify-start gap-4">
                {activeScreen ? (
                  <div className="w-full max-w-[330px] bg-[#070D19] border-2 border-slate-700/80 rounded-2xl p-3 space-y-3">
                    <div className="flex items-center justify-between text-[10px] font-mono text-slate-500 px-1 border-b border-slate-800 pb-2">
                      <span>{report.manifest.appLabel}</span>
                      <span>{activeScreen.linkedActivity?.split('.').pop() || 'XML Layout'}</span>
                    </div>
                    {renderInteractiveNode(activeScreen.rootNode)}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 py-8">No decoded XML layouts found in this APK.</p>
                )}

                {selectedNode && (
                  <div className="w-full bg-[#070D19] border border-slate-800 rounded-lg p-3 space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-100">Selected Element</span>
                      <button
                        type="button"
                        onClick={() => handleTraceNode(selectedNode)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-cyan-500 text-slate-950 font-semibold text-[11px] hover:bg-cyan-400"
                      >
                        <Crosshair className="w-3 h-3" />
                        Trace to Code
                      </button>
                    </div>
                    <p className="font-mono text-slate-300">
                      Class: {selectedNode.viewClass} · ID: {selectedNode.resourceId ?? 'none'}
                    </p>
                    <p className="font-mono text-slate-400">
                      onClick: {selectedNode.onClick ?? 'none'} · Bounds: {selectedNode.bounds.w}×{selectedNode.bounds.h}
                    </p>
                  </div>
                )}
              </div>
            </section>

            {/* Panel B: Code & Resource Explorer */}
            <section className="xl:col-span-5 bg-[#0E172A] border border-slate-800 rounded-xl flex flex-col overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-[#0B1324]">
                <div className="flex items-center gap-2">
                  <Code2 className="w-4 h-4 text-cyan-400" />
                  <h2 className="text-xs font-semibold text-slate-100">Panel B · Code &amp; Resource Trace</h2>
                </div>
                <div className="flex items-center gap-1 text-[11px]">
                  {[
                    { id: 'layout', label: 'Layout XML' },
                    { id: 'smali', label: 'Smali' },
                    { id: 'pseudo-java', label: 'Pseudo-Java' },
                    { id: 'arsc', label: 'ARSC' },
                  ].map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setPanelBTab(t.id as typeof panelBTab)}
                      className={`px-2 py-1 rounded ${
                        panelBTab === t.id ? 'bg-[#152238] text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="p-4 flex-1 overflow-y-auto space-y-4 max-h-[600px]">
                {/* Trace Chain Visualization */}
                {tracing ? (
                  <p className="text-xs text-cyan-300">Tracing element across AXML, ARSC, and DEX tables...</p>
                ) : trace ? (
                  <div className="space-y-3">
                    <p className="text-[11px] font-medium text-slate-400">Evidence-Backed Trace Chain</p>
                    <div className="space-y-1.5">
                      {trace.chain.map((step, i) => (
                        <div
                          key={step.stage}
                          className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-[#070D19] border border-slate-800 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="text-slate-500 font-mono mr-2">{i + 1}. {step.stage}:</span>
                            <span className="font-mono text-slate-100">{step.label}</span>
                            <span className="block text-[11px] text-slate-400 font-mono truncate">{step.detail}</span>
                          </div>
                          <span
                            className={`text-[11px] font-mono shrink-0 ${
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
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="p-4 rounded-lg bg-[#070D19] border border-slate-800 text-xs text-slate-400">
                    Click any button or view in <strong>Panel A</strong> to trace it to its decoded layout XML, ARSC resource ID, and candidate DEX class/method.
                  </div>
                )}

                {/* Reconstructed Code / XML Viewer */}
                <div className="bg-[#070D19] border border-slate-800 rounded-lg overflow-hidden">
                  <div className="px-3 py-2 border-b border-slate-800 text-[11px] font-mono text-slate-400 flex items-center justify-between">
                    <span>
                      {panelBTab === 'layout'
                        ? activeScreen?.layoutFile
                        : panelBTab === 'smali'
                          ? `Reconstructed Smali · ${trace?.candidates[0]?.className ?? 'Select element'}`
                          : panelBTab === 'pseudo-java'
                            ? `Reconstructed Pseudo-Java (NOT original source)`
                            : 'Matched ARSC Resource Entries'}
                    </span>
                    {trace?.layoutXmlLine && panelBTab === 'layout' && (
                      <span className="text-cyan-400">Line {trace.layoutXmlLine}</span>
                    )}
                  </div>
                  <pre className="p-3 text-[11px] font-mono text-slate-200 overflow-x-auto leading-5 max-h-[300px]">
                    {panelBTab === 'layout' && (activeScreen?.rawXml ?? 'No layout selected')}
                    {panelBTab === 'smali' &&
                      (trace?.candidates[0]?.smaliSnippet ??
                        'Click a UI button in Panel A to inspect its traced DEX/Smali representation.')}
                    {panelBTab === 'pseudo-java' &&
                      (trace?.candidates[0]?.pseudoJavaSnippet ??
                        'Click a UI button in Panel A to view its reconstructed structural class skeleton.')}
                    {panelBTab === 'arsc' &&
                      (trace?.referencedResources.length
                        ? trace.referencedResources.map((r) => `${r.idHex}  @${r.type}/${r.name} = "${r.value}"`).join('\n')
                        : 'No directly matched ARSC entries for the current selection.')}
                  </pre>
                </div>
              </div>
            </section>

            {/* Panel C: AI Debugger & Evidence Report */}
            <section className="xl:col-span-3 bg-[#0E172A] border border-slate-800 rounded-xl flex flex-col overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-800 flex items-center gap-2 bg-[#0B1324]">
                <Sparkles className="w-4 h-4 text-cyan-400" />
                <h2 className="text-xs font-semibold text-slate-100">Panel C · AI Debugger &amp; Evidence</h2>
              </div>
              <div className="p-4 flex-1 space-y-4 text-xs overflow-y-auto">
                {trace ? (
                  <>
                    <div className="space-y-2">
                      <p className="font-medium text-slate-200">Candidate Implementations ({trace.candidates.length})</p>
                      {trace.candidates.length === 0 ? (
                        <p className="text-amber-300">No static DEX method matched with high evidence.</p>
                      ) : (
                        trace.candidates.map((cand) => (
                          <div key={`${cand.className}.${cand.methodName}`} className="p-3 rounded-lg bg-[#070D19] border border-slate-800 space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-cyan-300 truncate">{cand.methodName}()</span>
                              <span className="font-mono text-[11px] text-emerald-400">{cand.confidence}</span>
                            </div>
                            <p className="font-mono text-[11px] text-slate-400 truncate">{cand.className}</p>
                            <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-slate-400 break-words">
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
                          `Analyze the traced Android UI element "${trace.selectedElement.text ?? trace.selectedElement.resourceId}" (${trace.selectedElement.viewClass}) in APK ${report.fileName} (${report.manifest.packageName}), layout ${trace.layoutFile}. Top DEX candidate: ${trace.candidates[0] ? `${trace.candidates[0].className}.${trace.candidates[0].methodName}` : 'Unresolved'}. Explain what this control likely triggers and any security or error-handling risks.`,
                        )
                      }
                      className="w-full py-2 px-3 rounded-lg bg-cyan-500 text-slate-950 font-semibold hover:bg-cyan-400 transition-colors"
                    >
                      Ask Gemini to Explain &amp; Audit Trace
                    </button>
                  </>
                ) : (
                  <div className="space-y-3 text-slate-400">
                    <p>Select any element in Panel A to inspect its evidence chain, candidate DEX methods, and launch a Gemini diagnosis.</p>
                    <div className="p-3 rounded-lg bg-[#070D19] border border-slate-800 space-y-1.5">
                      <p className="text-slate-200 font-medium flex items-center gap-1.5">
                        <Layers className="w-3.5 h-3.5 text-cyan-400" />
                        Logcat &amp; Live Runtime Monitor
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Status: NOT CONNECTED. Connect an authorized Android emulator/device bridge to stream live Logcat crashes and replay taps.
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
};
