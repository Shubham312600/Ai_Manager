import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_APK_SIZE_BYTES } from '../utils/streamingZip';
import {
  KeyRound,
  Sparkles,
  Upload,
} from 'lucide-react';
import type { ApkAnalysisReport } from '../types/workstation';
import { api, formatBytes } from '../services/api';
import { ApkExplorerLiveView } from './ApkExplorerLiveView';

interface ApkStudioViewProps {
  mode: 'workshop' | 'explorer';
  initialApkPath: string | null;
  onActiveApkChange?: (path: string | null) => void;
  onModeSwitch: (mode: 'workshop' | 'explorer') => void;
  onOpenInHex: (path: string) => void;
  onAskAiAboutTrace: (prompt: string) => void;
  onWorkspaceMutated?: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export const ApkStudioView: React.FC<ApkStudioViewProps> = ({
  mode,
  initialApkPath,
  onActiveApkChange,
  onModeSwitch,
  onOpenInHex,
  onAskAiAboutTrace,
  onWorkspaceMutated,
  onNotify,
}) => {
  const [apkList, setApkList] = useState<{ path: string; name: string; size: number; modifiedAt: string }[]>([]);
  const [report, setReport] = useState<ApkAnalysisReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [repackaging, setRepackaging] = useState(false);

  // Workshop sub-tabs
  const [workshopTab, setWorkshopTab] = useState<'overview' | 'manifest' | 'dex' | 'resources' | 'repackage'>('overview');
  const [selectedDexClass, setSelectedDexClass] = useState<string | null>(null);
  const [dexCodeFormat, setDexCodeFormat] = useState<'smali' | 'pseudo-java'>('smali');
  const [dexSearch, setDexSearch] = useState('');

  // Repackage / Dev Signing state
  const [modEntryPath, setModEntryPath] = useState('');
  const [modEntryContent, setModEntryContent] = useState('');
  const [signerAlias, setSignerAlias] = useState('aimanager-dev-key');
  const [repackageResult, setRepackageResult] = useState<{
    outputPath: string;
    sha256: string;
    size: number;
    signedWith: string;
    originalPreserved: string;
    compiledEntries?: string[];
    warnings: string[];
  } | null>(null);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const apkFileInputRef = useRef<HTMLInputElement | null>(null);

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
      try {
        const res = await api.analyzeApk(apkPath);
        setReport(res.report);
        onActiveApkChange?.(res.report.originalPath);
        const firstClass = res.report.dexFiles[0]?.classes[0]?.className ?? null;
        setSelectedDexClass(firstClass);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'APK binary analysis failed', 'error');
      } finally {
        setLoading(false);
      }
    },
    [onActiveApkChange, onNotify],
  );

  useEffect(() => {
    loadApks().then((list) => {
      const target = initialApkPath || list[0]?.path;
      if (target) inspectApk(target);
    });
  }, [initialApkPath, loadApks, inspectApk]);

  const handleUploadApk = async (file: File) => {
    if (file.size > MAX_APK_SIZE_BYTES) {
      onNotify(`APK is ${formatBytes(file.size)}, which exceeds the 2 GB limit.`, 'error');
      return;
    }
    if (!/\.(apk|apks|xapk|zip)$/i.test(file.name)) {
      onNotify('Please select an Android .apk, .apks, .xapk, or .zip package file.', 'error');
      return;
    }
    setLoading(true);
    setUploadStatus(`Uploading ${file.name} (0% — ${formatBytes(file.size)})...`);
    try {
      const res = await api.uploadApk(file, (progress) => {
        if (progress.percent < 100) {
          setUploadStatus(
            `Uploading ${file.name} — ${progress.percent}% (${formatBytes(progress.loaded)} / ${formatBytes(progress.total)})...`,
          );
        } else {
          setUploadStatus(`Analyzing binary AXML, ARSC & DEX tables in ${file.name}...`);
        }
      });
      setReport(res.report);
      onActiveApkChange?.(res.report.originalPath);
      setSelectedDexClass(res.report.dexFiles[0]?.classes[0]?.className ?? null);
      await loadApks();
      onWorkspaceMutated?.();
      onNotify(`Imported and analyzed ${file.name} (${formatBytes(file.size)})`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'APK upload failed', 'error');
    } finally {
      setLoading(false);
      setUploadStatus(null);
    }
  };

  const handleRepackage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!report || repackaging) return;
    if (!modEntryPath.trim()) {
      onNotify('Enter a target entry path inside the APK (e.g. assets/config.json or AndroidManifest.xml).', 'error');
      return;
    }
    setRepackaging(true);
    try {
      const res = await api.repackageApk(
        report.id,
        [{ entryPath: modEntryPath.trim(), content: modEntryContent }],
        signerAlias.trim() || 'aimanager-dev-key',
        undefined,
        report.originalPath,
      );
      setRepackageResult(res);
      await loadApks();
      onWorkspaceMutated?.();
      onNotify(`Rebuilt signed working copy at ${res.outputPath}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Repackaging failed', 'error');
    } finally {
      setRepackaging(false);
    }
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
            onChange={(e) => {
              if (e.target.value) void inspectApk(e.target.value);
            }}
            className="px-3 py-1.5 rounded-lg bg-panel border border-slate-800 text-xs font-mono text-slate-200 w-full sm:w-auto max-w-full sm:max-w-[300px] min-w-0 truncate"
          >
            {apkList.length === 0 ? (
              <option value="">No APKs imported</option>
            ) : (
              apkList.map((a) => (
                <option key={a.path} value={a.path}>
                  {a.name} ({formatBytes(a.size)})
                </option>
              ))
            )}
          </select>

          <input
            ref={apkFileInputRef}
            type="file"
            aria-label="Choose APK file from device"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleUploadApk(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            disabled={loading}
            onClick={() => apkFileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-elevated border border-slate-700 text-xs font-medium text-slate-100 hover:border-cyan-500/50 cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            <Upload className="w-3.5 h-3.5 text-cyan-400" />
            Import APK
          </button>

          <div className="flex items-center p-0.5 bg-panel border border-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => onModeSwitch('workshop')}
              className={`px-3 py-1 rounded-md text-xs font-medium whitespace-nowrap ${
                mode === 'workshop' ? 'bg-elevated text-cyan-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              APK Workshop
            </button>
            <button
              type="button"
              onClick={() => onModeSwitch('explorer')}
              className={`px-3 py-1 rounded-md text-xs font-medium whitespace-nowrap ${
                mode === 'explorer' ? 'bg-elevated text-cyan-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Live Preview &amp; Code
            </button>
          </div>
        </div>
      </div>

      {loading && (
        <div className="p-8 text-sm text-slate-400">
          {uploadStatus || 'Parsing binary APK structures (AXML, ARSC, DEX)...'}
        </div>
      )}

      {!loading && !report && (
        <div className="bg-panel border border-slate-800 rounded-xl p-10 text-center space-y-4">
          <p className="text-sm font-semibold text-slate-100">No Android APK Loaded</p>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            Upload any Android <span className="font-mono">.apk</span> file up to <strong>2 GB</strong> from your device for zero-OOM binary manifest decoding, DEX class inspection, Tap-to-Code layout tracing, and working-copy repackaging.
          </p>
          <button
            type="button"
            onClick={() => apkFileInputRef.current?.click()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400"
          >
            <Upload className="w-4 h-4" />
            Import APK from Device (up to 2 GB)
          </button>
        </div>
      )}

      {!loading && report && mode === 'workshop' && (
        <div className="space-y-5">
          {/* Metadata Summary Row */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="bg-panel border border-slate-800 rounded-xl p-4">
              <p className="text-[11px] text-slate-400">Package Name</p>
              <p className="text-sm font-mono font-semibold text-cyan-300 truncate mt-1">{report.manifest.packageName}</p>
            </div>
            <div className="bg-panel border border-slate-800 rounded-xl p-4">
              <p className="text-[11px] text-slate-400">Version / SDK</p>
              <p className="text-sm font-mono font-semibold text-slate-100 mt-1">
                v{report.manifest.versionName} ({report.manifest.versionCode}) · SDK {report.manifest.minSdkVersion}–
                {report.manifest.targetSdkVersion}
              </p>
            </div>
            <div className="bg-panel border border-slate-800 rounded-xl p-4">
              <p className="text-[11px] text-slate-400">DEX Classes &amp; Methods</p>
              <p className="text-sm font-mono font-semibold text-slate-100 mt-1">
                {report.dexFiles.reduce((s, d) => s + d.classCount, 0)} classes ·{' '}
                {report.dexFiles.reduce((s, d) => s + d.methodCount, 0)} methods
              </p>
            </div>
            <div className="bg-panel border border-slate-800 rounded-xl p-4">
              <p className="text-[11px] text-slate-400">ARSC Resources / Layouts</p>
              <p className="text-sm font-mono font-semibold text-slate-100 mt-1">
                {report.resources.length} entries · {report.layouts.length} screens
              </p>
            </div>
            <div className="bg-panel border border-slate-800 rounded-xl p-4">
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
                    workshopTab === tab.id ? 'bg-elevated text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  onActiveApkChange?.(report.originalPath);
                  onAskAiAboutTrace(
                    `Reverse engineer APK "${report.originalPath}" (package ${report.manifest.packageName}, v${report.manifest.versionName}). Inspect its decoded AndroidManifest.xml, permissions, exported components, layouts, ARSC resources, and DEX classes, and report architecture & security findings.`,
                  );
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/15 border border-cyan-500/40 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/25"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Reverse Engineer with AI
              </button>
              <button
                type="button"
                onClick={() => onOpenInHex(report.originalPath)}
                className="text-xs font-mono text-cyan-400 hover:underline"
              >
                Inspect Raw APK Bytes in Hex Editor
              </button>
            </div>
          </div>

          {/* Tab: Overview */}
          {workshopTab === 'overview' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <div className="bg-panel border border-slate-800 rounded-xl p-5 space-y-4">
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

              <div className="bg-panel border border-slate-800 rounded-xl p-5 space-y-4">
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
            <div className="bg-panel border border-slate-800 rounded-xl overflow-hidden">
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
              <div className="lg:col-span-4 bg-panel border border-slate-800 rounded-xl overflow-hidden flex flex-col max-h-[540px]">
                <div className="p-3 border-b border-slate-800">
                  <input
                    type="text"
                    aria-label="Search DEX classes"
                    value={dexSearch}
                    onChange={(e) => setDexSearch(e.target.value)}
                    placeholder="Filter classes or methods..."
                    className="w-full px-2.5 py-1.5 rounded bg-canvas border border-slate-700 text-xs text-slate-200"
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
                            selectedDexClass === cls.className ? 'bg-cyan-500/15' : 'hover:bg-elevated/60'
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

              <div className="lg:col-span-8 bg-panel border border-slate-800 rounded-xl overflow-hidden flex flex-col max-h-[540px]">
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
                              dexCodeFormat === 'smali' ? 'bg-elevated text-cyan-300' : 'text-slate-400'
                            }`}
                          >
                            Reconstructed Smali
                          </button>
                          <button
                            type="button"
                            onClick={() => setDexCodeFormat('pseudo-java')}
                            className={`px-2.5 py-1 rounded text-xs ${
                              dexCodeFormat === 'pseudo-java' ? 'bg-elevated text-cyan-300' : 'text-slate-400'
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
            <div className="bg-panel border border-slate-800 rounded-xl overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-subtle border-b border-slate-800 text-slate-400">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">Resource ID</th>
                    <th className="py-2.5 px-3 font-medium">Type</th>
                    <th className="py-2.5 px-3 font-medium">Name</th>
                    <th className="py-2.5 px-4 font-medium">Decoded Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono">
                  {report.resources.map((r) => (
                    <tr key={`${r.idHex}_${r.name}`} className="hover:bg-elevated/40">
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
              <form onSubmit={handleRepackage} className="bg-panel border border-slate-800 rounded-xl p-5 space-y-4">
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
                    className="w-full px-3 py-2 rounded-lg bg-canvas border border-slate-700 font-mono text-xs text-slate-100"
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
                    className="w-full px-3 py-2 rounded-lg bg-canvas border border-slate-700 font-mono text-xs text-slate-100"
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
                    className="w-full px-3 py-2 rounded-lg bg-canvas border border-slate-700 font-mono text-xs text-slate-100"
                  />
                </div>
                <button
                  type="submit"
                  disabled={repackaging || !modEntryPath.trim()}
                  className="px-4 py-2 rounded-lg bg-cyan-500 text-slate-950 font-semibold text-xs hover:bg-cyan-400 disabled:opacity-50"
                >
                  {repackaging ? 'Rebuilding & Signing...' : 'Rebuild & Sign Working Copy'}
                </button>
              </form>

              <div className="bg-panel border border-slate-800 rounded-xl p-5 space-y-3">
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
      {/* THREE-PANEL LIVE PREVIEW, CODE EDITOR & TAP-TO-CODE STUDIO           */}
      {/* ==================================================================== */}
      {!loading && report && mode === 'explorer' && (
        <ApkExplorerLiveView
          report={report}
          onAskAiAboutTrace={onAskAiAboutTrace}
          onLoadApkPath={async (apkPath) => {
            await loadApks();
            await inspectApk(apkPath);
          }}
          onWorkspaceMutated={async () => {
            await loadApks();
            onWorkspaceMutated?.();
          }}
          onNotify={onNotify}
        />
      )}
    </div>
  );
};
