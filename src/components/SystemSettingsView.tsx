import React, { useCallback, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  CheckCircle2,
  Cloud,
  Cpu,
  Lock,
  LogOut,
  Monitor,
  Moon,
  Plus,
  Puzzle,
  RefreshCw,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sun,
  UserCircle2,
} from 'lucide-react';
import type { GeminiModelStatus, PluginManifest } from '../types/workstation';
import { api, getApiBaseUrl, setApiBaseUrl } from '../services/api';
import type { ThemePreference } from '../utils/theme';

interface SystemSettingsViewProps {
  mode: 'plugins' | 'settings';
  user: User | null;
  firestoreOnline: boolean;
  driveConnected: boolean;
  activeModel: string;
  dualPaneDefault: boolean;
  themePreference: ThemePreference;
  onChangeTheme: (next: ThemePreference) => void;
  onToggleDualPaneDefault: (next: boolean) => void;
  onSignInGoogle: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onConnectDrive: () => Promise<void>;
  onDisconnectDrive: () => void;
  onModelChanged: (model: string) => void;
  onBackendUrlChanged: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

const PLUGINS_STORAGE_KEY = 'ai_manager_plugins_v1';

const DEFAULT_PLUGINS: PluginManifest[] = [
  {
    id: 'core.apk-binary-engine',
    name: 'Binary APK & DEX Analyzer',
    version: '1.0.0',
    author: 'AI Manager Core',
    description: 'Decodes binary AndroidManifest.xml (AXML), resources.arsc tables, and Dalvik DEX v035–v040 class metadata.',
    permissions: ['workspace:read', 'apk:inspect', 'apk:repackage-working-copy'],
    enabled: true,
    builtIn: true,
    apiVersion: '1.0',
  },
  {
    id: 'core.tap-to-code-tracer',
    name: 'Tap-to-Code Evidence Tracer',
    version: '1.0.0',
    author: 'AI Manager Core',
    description: 'Links decoded Android layout nodes to R.id entries, Activity bindings, and DEX handler methods with confidence scoring.',
    permissions: ['apk:inspect', 'code:preview'],
    enabled: true,
    builtIn: true,
    apiVersion: '1.0',
  },
  {
    id: 'core.archive-security-guard',
    name: 'Archive Zip-Slip & Bomb Guard',
    version: '1.0.0',
    author: 'AI Manager Core',
    description: 'Enforces strict 50 MB / 2,000 entry caps and blocks path traversal on ZIP/APK/TAR extraction.',
    permissions: ['archive:inspect', 'archive:extract'],
    enabled: true,
    builtIn: true,
    apiVersion: '1.0',
  },
  {
    id: 'core.runtime-probe',
    name: 'Sandboxed Runtime Probe',
    version: '1.0.0',
    author: 'AI Manager Core',
    description: 'Dynamically discovers host Node.js, TypeScript, Python 3, and compiler binaries without fabricating availability.',
    permissions: ['runtime:probe', 'runtime:exec-confined'],
    enabled: true,
    builtIn: true,
    apiVersion: '1.0',
  },
];

export const SystemSettingsView: React.FC<SystemSettingsViewProps> = ({
  mode,
  user,
  firestoreOnline,
  driveConnected,
  activeModel,
  dualPaneDefault,
  themePreference,
  onChangeTheme,
  onToggleDualPaneDefault,
  onSignInGoogle,
  onSignOut,
  onConnectDrive,
  onDisconnectDrive,
  onModelChanged,
  onBackendUrlChanged,
  onNotify,
}) => {
  // Plugins state
  const [plugins, setPlugins] = useState<PluginManifest[]>(() => {
    try {
      const raw = localStorage.getItem(PLUGINS_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as PluginManifest[]) : DEFAULT_PLUGINS;
    } catch {
      return DEFAULT_PLUGINS;
    }
  });
  const [manifestJson, setManifestJson] = useState('');
  const [showRegister, setShowRegister] = useState(false);

  // Settings / Gemini / Backend URL state
  const [modelStatus, setModelStatus] = useState<GeminiModelStatus | null>(null);
  const [checkingModel, setCheckingModel] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [backendUrlInput, setBackendUrlInput] = useState(() => getApiBaseUrl());

  const checkModelStatus = useCallback(
    async (modelOverride?: string) => {
      setCheckingModel(true);
      try {
        const res = await api.checkGeminiStatus(modelOverride);
        setModelStatus(res);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Failed to verify Gemini model availability', 'error');
      } finally {
        setCheckingModel(false);
      }
    },
    [onNotify],
  );

  useEffect(() => {
    if (mode === 'settings') {
      void checkModelStatus();
    }
  }, [mode, checkModelStatus]);

  const persistPlugins = (next: PluginManifest[]) => {
    setPlugins(next);
    try {
      localStorage.setItem(PLUGINS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  };

  const handleTogglePlugin = (id: string) => {
    const next = plugins.map((p) => (p.id === id ? { ...p, enabled: !p.enabled } : p));
    persistPlugins(next);
    const updated = next.find((p) => p.id === id);
    if (updated) {
      onNotify(`${updated.name} ${updated.enabled ? 'enabled' : 'disabled'}`);
    }
  };

  const handleRegisterManifest = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const parsed = JSON.parse(manifestJson) as Partial<PluginManifest>;
      if (!parsed.id || !parsed.name || !parsed.version) {
        throw new Error('Manifest requires id, name, and version fields.');
      }
      if (plugins.some((p) => p.id === parsed.id)) {
        throw new Error(`Plugin "${parsed.id}" is already registered.`);
      }
      const created: PluginManifest = {
        id: String(parsed.id).slice(0, 80),
        name: String(parsed.name).slice(0, 80),
        version: String(parsed.version).slice(0, 24),
        author: String(parsed.author || 'Custom Extension').slice(0, 60),
        description: String(parsed.description || 'User-registered plugin manifest (sandboxed metadata only).').slice(0, 240),
        permissions: Array.isArray(parsed.permissions) ? parsed.permissions.map(String).slice(0, 10) : ['workspace:read'],
        enabled: false,
        builtIn: false,
        apiVersion: '1.0',
      };
      persistPlugins([...plugins, created]);
      setManifestJson('');
      setShowRegister(false);
      onNotify(`Registered plugin manifest "${created.name}" (disabled by default for review)`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Invalid plugin manifest JSON', 'error');
    }
  };

  const handleSwitchModel = async (modelId: string) => {
    try {
      const res = await api.setGeminiModel(modelId);
      onModelChanged(res.activeModel);
      onNotify(`Active Gemini model set to ${res.activeModel}`);
      await checkModelStatus(res.activeModel);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to switch model', 'error');
    }
  };

  // =========================================================================
  // MODE 1: PLUGINS & EXTENSIONS
  // =========================================================================
  if (mode === 'plugins') {
    return (
      <div className="p-6 lg:p-8 space-y-6 max-w-6xl mx-auto">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h2 className="text-xl font-semibold text-slate-100 tracking-tight">Plugin Registry &amp; Extensions</h2>
            <p className="text-sm text-slate-400 mt-1">
              Inspect built-in workstation engines, review declared permissions, and register sandboxed extension manifests.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowRegister((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400"
          >
            <Plus className="w-3.5 h-3.5" />
            Register Manifest
          </button>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 rounded-lg px-4 py-3 text-xs text-slate-300 flex items-start gap-2.5">
          <Lock className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
          <div>
            <span className="font-semibold text-slate-100">Untrusted Code Isolation:</span> Custom manifests are validated as
            declarative metadata only—arbitrary third-party JavaScript execution is disabled to protect workspace files and cloud tokens.
          </div>
        </div>

        {showRegister && (
          <form onSubmit={handleRegisterManifest} className="bg-slate-900/90 border border-slate-800 rounded-lg p-5 space-y-3">
            <label htmlFor="plugin-manifest-input" className="block text-xs font-semibold text-slate-200">
              Extension Manifest JSON
            </label>
            <textarea
              id="plugin-manifest-input"
              rows={5}
              value={manifestJson}
              onChange={(e) => setManifestJson(e.target.value)}
              placeholder='{"id":"custom.linter","name":"Custom Spec Linter","version":"0.1.0","author":"Team","description":"Validates custom rules","permissions":["workspace:read"]}'
              className="w-full bg-slate-950 border border-slate-700 rounded p-3 font-mono text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowRegister(false)}
                className="px-3 py-1.5 rounded border border-slate-700 text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 rounded bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400"
              >
                Validate &amp; Register
              </button>
            </div>
          </form>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {plugins.map((plugin) => (
            <div key={plugin.id} className="bg-slate-900/90 border border-slate-800 rounded-lg p-5 flex flex-col justify-between gap-4">
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <Puzzle className="w-4 h-4 text-cyan-400 shrink-0" />
                      <h3 className="text-sm font-semibold text-slate-100">{plugin.name}</h3>
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                      {plugin.id} · v{plugin.version} · {plugin.author}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={plugin.enabled}
                    aria-label={`Toggle ${plugin.name}`}
                    onClick={() => handleTogglePlugin(plugin.id)}
                    className={`px-2.5 py-1 rounded text-xs font-medium border transition-colors ${
                      plugin.enabled
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                        : 'border-slate-700 bg-slate-950 text-slate-400'
                    }`}
                  >
                    {plugin.enabled ? 'Enabled' : 'Disabled'}
                  </button>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">{plugin.description}</p>
              </div>

              <div className="border-t border-slate-800 pt-3 text-[11px] font-mono text-slate-400">
                Permissions: {plugin.permissions.join(', ')}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // =========================================================================
  // MODE 2: WORKSTATION SETTINGS
  // =========================================================================
  return (
    <div className="p-6 lg:p-8 space-y-6 max-w-5xl mx-auto">
      <div className="border-b border-slate-800 pb-4">
        <h2 className="text-xl font-semibold text-slate-100 tracking-tight">Workstation Settings &amp; Integrations</h2>
        <p className="text-sm text-slate-400 mt-1">
          Configure appearance themes, Android APK backend connectivity, Google Account sync, Google Drive, and Gemini model verification.
        </p>
      </div>

      {/* Appearance & Theme (Dark / Light / System) */}
      <section className="bg-slate-900/90 border border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          {themePreference === 'light' ? (
            <Sun className="w-5 h-5 text-amber-400" />
          ) : themePreference === 'system' ? (
            <Monitor className="w-5 h-5 text-cyan-400" />
          ) : (
            <Moon className="w-5 h-5 text-cyan-400" />
          )}
          <div>
            <h3 className="text-sm font-semibold text-slate-100">Appearance &amp; Theme</h3>
            <p className="text-xs text-slate-400">
              Choose Dark, Light, or follow your device&apos;s System appearance automatically.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3" role="radiogroup" aria-label="Application theme">
          {(
            [
              {
                id: 'dark' as ThemePreference,
                label: 'Dark',
                note: 'Deep obsidian studio surface for low-light work',
                icon: Moon,
              },
              {
                id: 'light' as ThemePreference,
                label: 'Light',
                note: 'Crisp high-contrast daylight workstation',
                icon: Sun,
              },
              {
                id: 'system' as ThemePreference,
                label: 'System',
                note: 'Automatically matches your OS or Android theme',
                icon: Monitor,
              },
            ]
          ).map((opt) => {
            const Icon = opt.icon;
            const selected = themePreference === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => onChangeTheme(opt.id)}
                className={`text-left p-3.5 rounded-md border transition-colors ${
                  selected
                    ? 'border-cyan-500 bg-cyan-500/10'
                    : 'border-slate-800 bg-slate-950 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-100">
                    <Icon className="w-4 h-4 text-cyan-400" />
                    {opt.label}
                  </span>
                  {selected && <CheckCircle2 className="w-4 h-4 text-cyan-400" />}
                </div>
                <div className="text-[11px] text-slate-400 mt-1.5">{opt.note}</div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Account & Firestore Cloud Sync */}
      <section className="bg-slate-900/90 border border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <UserCircle2 className="w-5 h-5 text-cyan-400" />
            <div>
              <h3 className="text-sm font-semibold text-slate-100">Google Account &amp; Firebase Cloud Sync</h3>
              <p className="text-xs text-slate-400">
                Optional sign-in syncs your bookmarks, model preference, and audit history to Firestore. Local workspace works offline without sign-in.
              </p>
            </div>
          </div>
          <span className={`text-xs font-mono ${firestoreOnline ? 'text-emerald-400' : 'text-amber-400'}`}>
            Firestore: {firestoreOnline ? 'Reachable' : 'Offline Mode'}
          </span>
        </div>

        <div className="bg-slate-950 border border-slate-800 rounded-md p-4 flex flex-wrap items-center justify-between gap-4">
          {user ? (
            <>
              <div>
                <div className="text-sm font-medium text-slate-100">{user.displayName || 'Signed-in Developer'}</div>
                <div className="text-xs font-mono text-slate-400">{user.email}</div>
              </div>
              <button
                type="button"
                disabled={authBusy}
                onClick={async () => {
                  setAuthBusy(true);
                  try {
                    await onSignOut();
                  } finally {
                    setAuthBusy(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-700 bg-slate-900 text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </>
          ) : (
            <>
              <div className="text-xs text-slate-400">Not signed in. Bookmarks and settings are currently stored locally.</div>
              <button
                type="button"
                disabled={authBusy}
                onClick={async () => {
                  setAuthBusy(true);
                  try {
                    await onSignInGoogle();
                  } finally {
                    setAuthBusy(false);
                  }
                }}
                className="inline-flex items-center gap-2.5 px-3.5 py-2 rounded-[4px] bg-white text-[#1F1F1F] border border-[#747775] text-xs font-medium hover:bg-slate-100 transition-colors"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M23.49 12.27c0-.79-.07-1.55-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.28v3.1A12 12 0 0 0 12 24Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.29a7.2 7.2 0 0 1 0-4.58v-3.1H1.28a12 12 0 0 0 0 10.78l4-3.1Z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.61l4 3.1c.95-2.84 3.6-4.95 6.72-4.95Z"
                  />
                </svg>
                Sign in with Google
              </button>
            </>
          )}
        </div>
      </section>

      {/* Google Drive Authorization */}
      <section className="bg-slate-900/90 border border-slate-800 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-2.5">
          <Cloud className="w-5 h-5 text-cyan-400 shrink-0 mt-0.5" />
          <div>
            <h3 className="text-sm font-semibold text-slate-100">Google Drive Integration</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Separate OAuth scope (<span className="font-mono text-slate-300">drive</span>). Access token is held strictly in browser memory and never sent to Gemini.
            </p>
          </div>
        </div>
        {driveConnected ? (
          <div className="flex items-center gap-3">
            <span className="text-xs font-mono text-emerald-400">Connected</span>
            <button
              type="button"
              onClick={onDisconnectDrive}
              className="px-3 py-1.5 rounded border border-rose-500/40 bg-rose-500/10 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
            >
              Disconnect
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => void onConnectDrive()}
            className="px-3.5 py-1.5 rounded border border-cyan-500/40 bg-cyan-500/10 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20"
          >
            Connect Google Drive
          </button>
        )}
      </section>

      {/* Gemini Model Policy (Server-side key only, zero API key inputs) */}
      <section className="bg-slate-900/90 border border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Cpu className="w-5 h-5 text-cyan-400" />
            <div>
              <h3 className="text-sm font-semibold text-slate-100">Gemini Model Configuration</h3>
              <p className="text-xs text-slate-400">
                Credentials stay strictly on the server (<span className="font-mono">GEMINI_API_KEY</span>). Models are never silently substituted.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={checkingModel}
            onClick={() => void checkModelStatus(activeModel)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-700 bg-slate-950 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checkingModel ? 'animate-spin' : ''}`} />
            Verify Model
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {[
            { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite', note: 'Default configured workstation model' },
            { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', note: 'Explicit alternative for complex audits & refactors' },
          ].map((opt) => {
            const selected = activeModel === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => void handleSwitchModel(opt.id)}
                className={`text-left p-3.5 rounded-md border transition-colors ${
                  selected
                    ? 'border-cyan-500 bg-cyan-500/10'
                    : 'border-slate-800 bg-slate-950 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-100">{opt.label}</span>
                  {selected && <CheckCircle2 className="w-4 h-4 text-cyan-400" />}
                </div>
                <div className="text-[11px] font-mono text-cyan-300 mt-1">{opt.id}</div>
                <div className="text-[11px] text-slate-400 mt-1">{opt.note}</div>
              </button>
            );
          })}
        </div>

        {modelStatus && (
          <div className="bg-slate-950 border border-slate-800 rounded p-3 text-xs font-mono space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Active Model: {modelStatus.activeModel}</span>
              <span className={modelStatus.available ? 'text-emerald-400' : 'text-amber-400'}>
                {modelStatus.available ? 'Verified Available' : 'Configuration Required'}
              </span>
            </div>
            {modelStatus.error && <div className="text-amber-300">{modelStatus.error}</div>}
          </div>
        )}
      </section>

      {/* Workspace Defaults & Security */}
      <section className="bg-slate-900/90 border border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <SlidersHorizontal className="w-5 h-5 text-cyan-400" />
          <h3 className="text-sm font-semibold text-slate-100">Workspace Preferences &amp; Security</h3>
        </div>
        <div className="flex items-center justify-between gap-4 py-2 border-b border-slate-800">
          <div>
            <div className="text-xs font-medium text-slate-200">Dual-Pane File Manager by Default</div>
            <div className="text-xs text-slate-400">Open File Manager with side-by-side workspace panes on desktop viewports.</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={dualPaneDefault}
            onClick={() => onToggleDualPaneDefault(!dualPaneDefault)}
            className={`px-3 py-1 rounded text-xs font-medium border ${
              dualPaneDefault
                ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-300'
                : 'border-slate-700 bg-slate-950 text-slate-400'
            }`}
          >
            {dualPaneDefault ? 'Enabled' : 'Single Pane'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-slate-300">
          <div className="flex items-start gap-2 bg-slate-950 border border-slate-800 rounded p-3">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-medium text-slate-100">Confined Workspace Sandbox</div>
              <div className="text-slate-400 mt-0.5">All file, archive, and terminal APIs enforce canonical path confinement inside workspace/.</div>
            </div>
          </div>
          <div className="flex items-start gap-2 bg-slate-950 border border-slate-800 rounded p-3">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-medium text-slate-100">Non-Destructive Patching</div>
              <div className="text-slate-400 mt-0.5">AI edits stage diffs for manual approval and auto-checkpoint prior to applying; original APKs stay untouched.</div>
            </div>
          </div>
        </div>
      </section>

      {/* Android APK Packaging & Remote Backend URL */}
      <section className="bg-slate-900/90 border border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex items-start gap-2.5">
          <Smartphone className="w-5 h-5 text-cyan-400 shrink-0 mt-0.5" />
          <div>
            <h3 className="text-sm font-semibold text-slate-100">Android APK &amp; Backend Server URL</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Package ID: <span className="font-mono text-slate-300">com.aimanager.workstation</span> · Push to GitHub to automatically build and publish the Android APK under your repository&apos;s Releases tab.
            </p>
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            try {
              const saved = setApiBaseUrl(backendUrlInput);
              setBackendUrlInput(saved);
              onNotify(
                saved
                  ? `Connected API client to ${saved}`
                  : 'Reset API client to same-origin web server',
              );
              onBackendUrlChanged();
            } catch (err) {
              onNotify(err instanceof Error ? err.message : 'Invalid server URL', 'error');
            }
          }}
          className="space-y-2.5"
        >
          <label htmlFor="apk-backend-url" className="flex items-center gap-1.5 text-xs font-medium text-slate-300">
            <Server className="w-3.5 h-3.5 text-cyan-400" />
            Backend Server URL (for installed Android APK)
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id="apk-backend-url"
              type="url"
              value={backendUrlInput}
              onChange={(e) => setBackendUrlInput(e.target.value)}
              placeholder="Leave blank for web same-origin, or enter https://your-server-url"
              className="flex-1 min-w-[220px] bg-slate-950 border border-slate-700 rounded-md px-3 py-2 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
            />
            <button
              type="submit"
              className="px-3.5 py-2 rounded-md bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400 whitespace-nowrap"
            >
              Save &amp; Connect
            </button>
            {backendUrlInput && (
              <button
                type="button"
                onClick={() => {
                  setApiBaseUrl('');
                  setBackendUrlInput('');
                  onNotify('Reset API client to same-origin web server');
                  onBackendUrlChanged();
                }}
                className="px-3 py-2 rounded-md border border-slate-700 bg-slate-950 text-xs text-slate-300 hover:bg-slate-800 whitespace-nowrap"
              >
                Reset
              </button>
            )}
          </div>
        </form>
      </section>
    </div>
  );
};
