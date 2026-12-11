import React, { useCallback, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Cpu,
  ExternalLink,
  KeyRound,
  Lock,
  LogOut,
  Mail,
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
import {
  api,
  getApiBaseUrl,
  isAiStudioPreviewUrl,
  setApiBaseUrl,
  testRemoteBackendConnection,
} from '../services/api';
import {
  FIREBASE_PROJECT_ID,
  getNativeAndroidSigningInfo,
  isNativeCapacitorApp,
  sendPasswordReset,
} from '../services/firebaseClient';
import type { ThemePreference } from '../utils/theme';

interface SystemSettingsViewProps {
  mode: 'plugins' | 'settings';
  user: User | null;
  firestoreOnline: boolean;
  backendOffline: boolean;
  driveConnected: boolean;
  workspaceAuthError?: string | null;
  onClearWorkspaceAuthError?: () => void;
  activeModel: string;
  dualPaneDefault: boolean;
  themePreference: ThemePreference;
  onChangeTheme: (next: ThemePreference) => void;
  onToggleDualPaneDefault: (next: boolean) => void;
  onSignInGoogle: () => Promise<void>;
  onSignInEmail: (email: string, password: string) => Promise<void>;
  onRegisterEmail: (email: string, password: string) => Promise<void>;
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
  backendOffline,
  driveConnected,
  workspaceAuthError,
  onClearWorkspaceAuthError,
  activeModel,
  dualPaneDefault,
  themePreference,
  onChangeTheme,
  onToggleDualPaneDefault,
  onSignInGoogle,
  onSignInEmail,
  onRegisterEmail,
  onSignOut,
  onConnectDrive,
  onDisconnectDrive,
  onModelChanged,
  onBackendUrlChanged,
  onNotify,
}) => {
  const isNativeApp = isNativeCapacitorApp();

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

  // Settings / Gemini / Backend URL / Auth state
  const [modelStatus, setModelStatus] = useState<GeminiModelStatus | null>(null);
  const [checkingModel, setCheckingModel] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authTab, setAuthTab] = useState<'signin' | 'register'>('signin');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showEmailProviderGuide, setShowEmailProviderGuide] = useState(false);
  const [backendUrlInput, setBackendUrlInput] = useState(() => getApiBaseUrl());
  const [connectingBackend, setConnectingBackend] = useState(false);
  const [backendConnectFeedback, setBackendConnectFeedback] = useState<{
    tone: 'info' | 'success' | 'error';
    message: string;
  } | null>(null);
  const [androidSigningInfo, setAndroidSigningInfo] = useState<{ packageName: string; sha1: string } | null>(null);
  const [workspaceConnecting, setWorkspaceConnecting] = useState(false);

  useEffect(() => {
    if (isNativeApp && mode === 'settings') {
      void getNativeAndroidSigningInfo().then(setAndroidSigningInfo);
    }
  }, [isNativeApp, mode]);

  const checkModelStatus = useCallback(
    async (modelOverride?: string, silentOnError = false, force = false) => {
      if (backendOffline) {
        setModelStatus(null);
        return;
      }
      setCheckingModel(true);
      try {
        const res = await api.checkGeminiStatus(modelOverride, force);
        setModelStatus(res);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to verify Gemini model availability';
        setModelStatus({
          requestedModel: 'gemini-3.5-flash-lite',
          activeModel: modelOverride || activeModel || 'gemini-3.5-flash-lite',
          available: false,
          checkedAt: new Date().toISOString(),
          error: msg,
          apiKeyConfigured: true,
          supportedAlternatives: [
            { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite', note: '' },
            { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', note: '' },
          ],
        });
        if (!silentOnError) {
          onNotify(msg, 'error');
        }
      } finally {
        setCheckingModel(false);
      }
    },
    [activeModel, backendOffline, onNotify],
  );

  useEffect(() => {
    if (mode === 'settings' && !backendOffline) {
      void checkModelStatus(undefined, true, false);
    }
  }, [mode, backendOffline, checkModelStatus]);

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
    if (backendOffline) {
      onNotify('Connect a Backend Server URL above before switching server Gemini models.', 'error');
      return;
    }
    try {
      const res = await api.setGeminiModel(modelId);
      onModelChanged(res.activeModel);
      onNotify(`Active Gemini model set to ${res.activeModel}`);
      await checkModelStatus(res.activeModel, false, true);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to switch model', 'error');
    }
  };

  const handleEmailAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!emailInput.trim() || !passwordInput) {
      onNotify('Enter both your email address and password.', 'error');
      return;
    }
    setAuthBusy(true);
    setShowEmailProviderGuide(false);
    try {
      if (authTab === 'signin') {
        await onSignInEmail(emailInput, passwordInput);
      } else {
        await onRegisterEmail(emailInput, passwordInput);
      }
      setPasswordInput('');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.toLowerCase().includes('not enabled in firebase console')) {
        setShowEmailProviderGuide(true);
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handlePasswordReset = async () => {
    if (!emailInput.trim()) {
      onNotify('Enter your email address first to receive a password reset link.', 'error');
      return;
    }
    setAuthBusy(true);
    try {
      await sendPasswordReset(emailInput);
      onNotify(`Password reset email sent to ${emailInput.trim()}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to send password reset email.';
      if (msg.toLowerCase().includes('not enabled in firebase console')) {
        setShowEmailProviderGuide(true);
      }
      onNotify(msg, 'error');
    } finally {
      setAuthBusy(false);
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

  const previewUrlWarning = isAiStudioPreviewUrl(backendUrlInput);

  const backendServerCard = (
    <section
      className={`bg-slate-900/90 border rounded-lg p-5 space-y-4 ${
        backendOffline ? 'border-cyan-500/50' : 'border-slate-800'
      }`}
    >
      <div className="flex items-start gap-2.5">
        <Smartphone className="w-5 h-5 shrink-0 mt-0.5 text-cyan-400" />
        <div>
          <h3 className="text-sm font-semibold text-slate-100">Android APK &amp; Backend Server URL</h3>
          <p className="text-xs text-slate-400 mt-0.5">
            {backendOffline
              ? 'On-Device Standalone Mode is active — local files, Code Studio, Archives, APK Inspector, Checkpoints, and Terminal work directly on your device without a server URL. Only enter a public deployed Cloud Run URL if you need server-side Gemini AI or host Python/Node/GCC runtimes.'
              : 'Package ID: com.aimanager.workstation · Connected to workstation backend server.'}
          </p>
        </div>
      </div>

      {previewUrlWarning && (
        <div className="rounded-md border border-amber-500/40 bg-amber-950/30 p-3 text-xs text-amber-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <span>
            AI Studio preview URLs (<span className="font-mono">ais-pre-*.run.app</span> / <span className="font-mono">ais-dev-*.run.app</span>) require a signed-in Google browser session and cannot be called from an installed Android APK. Click <strong>Use On-Device Mode</strong> below to run locally, or deploy your backend to a public Cloud Run URL.
          </span>
        </div>
      )}

      <form
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          if (connectingBackend) return;
          const raw = backendUrlInput.trim();
          if (!raw) {
            setApiBaseUrl('');
            setBackendUrlInput('');
            setBackendConnectFeedback({
              tone: 'info',
              message: 'Using On-Device Standalone / same-origin mode.',
            });
            onNotify('Switched to On-Device / same-origin mode');
            onBackendUrlChanged();
            return;
          }
          if (isAiStudioPreviewUrl(raw)) {
            const msg =
              'AI Studio preview URLs cannot connect from an Android APK. Clear the URL for On-Device Mode or enter a public Cloud Run deployment URL.';
            setBackendConnectFeedback({ tone: 'error', message: msg });
            onNotify(msg, 'error');
            return;
          }

          setConnectingBackend(true);
          setBackendConnectFeedback({ tone: 'info', message: 'Testing server connection (10s timeout)...' });
          try {
            const probe = await testRemoteBackendConnection(raw);
            if (probe.normalizedUrl) {
              setBackendUrlInput(probe.normalizedUrl);
            }
            if (probe.ok) {
              setApiBaseUrl(probe.normalizedUrl);
              setBackendConnectFeedback({ tone: 'success', message: probe.message });
              onNotify(probe.message, 'info');
              onBackendUrlChanged();
            } else {
              setBackendConnectFeedback({ tone: 'error', message: probe.message });
              onNotify(probe.message, 'error');
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Invalid server URL';
            setBackendConnectFeedback({ tone: 'error', message: msg });
            onNotify(msg, 'error');
          } finally {
            setConnectingBackend(false);
          }
        }}
        className="space-y-2.5"
      >
        <label htmlFor="apk-backend-url" className="flex items-center gap-1.5 text-xs font-medium text-slate-300">
          <Server className="w-3.5 h-3.5 text-cyan-400" />
          Optional Remote Backend Server URL
        </label>
        <div className="flex flex-wrap gap-2">
          <input
            id="apk-backend-url"
            type="text"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={backendUrlInput}
            onChange={(e) => {
              setBackendUrlInput(e.target.value);
              if (backendConnectFeedback) setBackendConnectFeedback(null);
            }}
            placeholder="Leave blank for On-Device Mode, or enter deployed https:// URL"
            className="flex-1 min-w-[220px] bg-slate-950 border border-slate-700 rounded-md px-3 py-2 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
          />
          <button
            type="submit"
            disabled={connectingBackend}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400 whitespace-nowrap disabled:opacity-60"
          >
            {connectingBackend && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
            {connectingBackend ? 'Connecting...' : 'Save & Connect'}
          </button>
          <button
            type="button"
            disabled={connectingBackend}
            onClick={() => {
              setApiBaseUrl('');
              setBackendUrlInput('');
              setBackendConnectFeedback({
                tone: 'info',
                message: 'Switched to On-Device Standalone Mode.',
              });
              onNotify('Using On-Device Standalone Mode');
              onBackendUrlChanged();
            }}
            className="px-3 py-2 rounded-md border border-slate-700 bg-slate-950 text-xs text-slate-200 hover:bg-slate-800 whitespace-nowrap disabled:opacity-50"
          >
            Use On-Device Mode
          </button>
        </div>
        {backendConnectFeedback && (
          <div
            role="status"
            className={`rounded-md border px-3 py-2 text-xs flex items-start gap-2 ${
              backendConnectFeedback.tone === 'success'
                ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300'
                : backendConnectFeedback.tone === 'error'
                  ? 'border-rose-500/40 bg-rose-950/30 text-rose-200'
                  : 'border-cyan-500/30 bg-cyan-950/20 text-cyan-200'
            }`}
          >
            {backendConnectFeedback.tone === 'success' ? (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            ) : backendConnectFeedback.tone === 'error' ? (
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            ) : (
              <RefreshCw className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${connectingBackend ? 'animate-spin' : ''}`} />
            )}
            <span className="break-words">{backendConnectFeedback.message}</span>
          </div>
        )}
      </form>
    </section>
  );

  // =========================================================================
  // MODE 2: WORKSTATION SETTINGS
  // =========================================================================
  return (
    <div className="p-6 lg:p-8 space-y-6 max-w-5xl mx-auto">
      <div className="border-b border-slate-800 pb-4">
        <h2 className="text-xl font-semibold text-slate-100 tracking-tight">Workstation Settings &amp; Integrations</h2>
        <p className="text-sm text-slate-400 mt-1">
          Configure appearance themes, Android APK backend connectivity, account sign-in, Google Workspace (Drive, Picker, Gmail), and Gemini model verification.
        </p>
      </div>

      {/* Promote Backend Server URL card to the top when running offline */}
      {backendOffline && backendServerCard}

      {/* Appearance & Theme (Dark / Light / System) */}
      <section className="bg-slate-900/90 border border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex items-start gap-2.5">
          {themePreference === 'light' ? (
            <Sun className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
          ) : themePreference === 'system' ? (
            <Monitor className="w-5 h-5 text-cyan-400 shrink-0 mt-0.5" />
          ) : (
            <Moon className="w-5 h-5 text-cyan-400 shrink-0 mt-0.5" />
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
                    <Icon className="w-4 h-4 text-cyan-400 shrink-0" />
                    {opt.label}
                  </span>
                  {selected && <CheckCircle2 className="w-4 h-4 text-cyan-400 shrink-0" />}
                </div>
                <div className="text-[11px] text-slate-400 mt-1.5">{opt.note}</div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Account & Cloud Sync */}
      <section className="bg-slate-900/90 border border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex items-start gap-2.5">
          <UserCircle2 className="w-5 h-5 text-cyan-400 shrink-0 mt-0.5" />
          <div>
            <h3 className="text-sm font-semibold text-slate-100">Account &amp; Cloud Sync</h3>
            <p className="text-xs text-slate-400">
              Sign in to sync your bookmarks, preferences, and audit history. Local workspace tools work without sign-in.
            </p>
          </div>
        </div>

        <div className="bg-slate-950 border border-slate-800 rounded-md p-4 space-y-4">
          {user ? (
            <div className="flex flex-wrap items-center justify-between gap-4">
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
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-400">
                  {isNativeApp
                    ? 'Inside the Android APK, use Email & Password below (Google OAuth popups require Chrome or a desktop browser).'
                    : 'Sign in with Google or an Email & Password account.'}
                </div>
                {!isNativeApp && (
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
                )}
              </div>

              {/* Email & Password Form (compatible with Android WebView & all web browsers) */}
              <form onSubmit={(e) => void handleEmailAuthSubmit(e)} className="border-t border-slate-800 pt-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300">
                    <KeyRound className="w-3.5 h-3.5 text-cyan-400" />
                    Email &amp; Password Sign-In
                  </span>
                  <div className="inline-flex rounded border border-slate-700 overflow-hidden text-[11px]">
                    <button
                      type="button"
                      onClick={() => setAuthTab('signin')}
                      className={`px-2.5 py-1 font-medium ${
                        authTab === 'signin' ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Sign In
                    </button>
                    <button
                      type="button"
                      onClick={() => setAuthTab('register')}
                      className={`px-2.5 py-1 font-medium ${
                        authTab === 'register' ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Create Account
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="email"
                    autoComplete="email"
                    aria-label="Email address"
                    value={emailInput}
                    onChange={(e) => setEmailInput(e.target.value)}
                    placeholder="Email address"
                    className="bg-slate-900 border border-slate-700 rounded-md px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                  />
                  <input
                    type="password"
                    autoComplete={authTab === 'signin' ? 'current-password' : 'new-password'}
                    aria-label="Password"
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder="Password (min. 6 characters)"
                    className="bg-slate-900 border border-slate-700 rounded-md px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  {authTab === 'signin' ? (
                    <button
                      type="button"
                      disabled={authBusy}
                      onClick={() => void handlePasswordReset()}
                      className="text-xs text-cyan-400 hover:text-cyan-300 underline-offset-2 hover:underline disabled:opacity-50"
                    >
                      Forgot password?
                    </button>
                  ) : (
                    <span className="text-[11px] text-slate-400">New here? Create an account for this APK.</span>
                  )}
                  <button
                    type="submit"
                    disabled={authBusy}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400 disabled:opacity-50"
                  >
                    <Mail className="w-3.5 h-3.5" />
                    {authBusy ? 'Please wait...' : authTab === 'signin' ? 'Sign In with Email' : 'Create Account'}
                  </button>
                </div>

                {showEmailProviderGuide && (
                  <div className="bg-amber-500/10 border border-amber-500/40 rounded-md p-3 text-xs text-amber-200 space-y-1.5">
                    <div className="font-semibold text-amber-100">One-time Firebase Console step required for Email sign-in:</div>
                    <ol className="list-decimal list-inside space-y-1 text-[11px] text-amber-200/90">
                      <li>
                        Open <span className="font-mono break-all">console.firebase.google.com/project/{FIREBASE_PROJECT_ID || 'your-project'}/authentication/providers</span>
                      </li>
                      <li>
                        Tap <strong>Add new provider → Email/Password</strong>, toggle <strong>Enable</strong> ON, and tap <strong>Save</strong>.
                      </li>
                      <li>
                        Return here and tap <strong>Create Account</strong> first (if you haven&apos;t registered an Email/Password login yet), then <strong>Sign In with Email</strong>.
                      </li>
                    </ol>
                  </div>
                )}
              </form>
            </>
          )}
        </div>
      </section>

      {/* Google Workspace (Drive, Picker & Gmail) Authorization */}
      <section className="bg-slate-900/90 border border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-2.5 max-w-2xl">
            <Cloud className="w-5 h-5 text-cyan-400 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-semibold text-slate-100">Google Workspace (Drive, Picker &amp; Gmail)</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                {isNativeApp
                  ? 'Google blocks browser OAuth popups in WebViews, so this Android app uses native Google Play Services Authorization to access Google Drive and Gmail directly inside the app.'
                  : 'Connect Google Drive, Google Picker, and Gmail using client-side OAuth. Access tokens stay strictly in memory and are cleared on sign-out.'}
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
              disabled={workspaceConnecting}
              onClick={async () => {
                setWorkspaceConnecting(true);
                try {
                  await onConnectDrive();
                } finally {
                  setWorkspaceConnecting(false);
                }
              }}
              className="inline-flex items-center gap-2.5 px-3.5 py-2 rounded-[4px] bg-white text-[#1F1F1F] border border-[#747775] text-xs font-medium hover:bg-slate-100 transition-colors disabled:opacity-60"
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
              {workspaceConnecting ? 'Authorizing...' : 'Sign in with Google'}
            </button>
          )}
        </div>

        {!driveConnected && workspaceAuthError && (
          <div
            role="alert"
            className="bg-rose-950/50 border border-rose-500/50 rounded-md p-3.5 text-xs text-rose-100 flex items-start justify-between gap-3"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-1 min-w-0">
                <div className="font-semibold text-rose-100">Google Workspace Authorization Diagnostic</div>
                <p className="text-[11px] text-rose-200/95 break-words leading-relaxed">{workspaceAuthError}</p>
              </div>
            </div>
            {onClearWorkspaceAuthError && (
              <button
                type="button"
                onClick={onClearWorkspaceAuthError}
                className="px-2 py-1 rounded border border-rose-500/40 text-[11px] text-rose-200 hover:bg-rose-500/20 shrink-0"
              >
                Dismiss
              </button>
            )}
          </div>
        )}

        {isNativeApp && (
          <div className="bg-slate-950 border border-slate-800 rounded-md p-3.5 text-xs space-y-2.5">
            <div className="font-semibold text-slate-200">
              One-Time Android OAuth Setup (Google Cloud Console)
            </div>
            <ol className="list-decimal list-inside space-y-1 text-[11px] text-slate-400">
              <li>
                In project <span className="font-mono text-cyan-300">{FIREBASE_PROJECT_ID || 'your-project'}</span>, open{' '}
                <strong>APIs &amp; Services → Credentials</strong> and create an <strong>Android</strong> OAuth 2.0 Client ID using the exact Package Name and SHA-1 below.
              </li>
              <li>
                Open <strong>Google Auth Platform (OAuth consent screen) → Audience → Test users</strong> and add the Google email signed in on your phone (if Publishing status is <strong>Testing</strong>, unlisted Google accounts are immediately cancelled by Play Services).
              </li>
            </ol>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              <div className="bg-slate-900 border border-slate-800 rounded p-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500">Package Name</div>
                  <div className="font-mono text-[11px] text-slate-200 break-all mt-0.5">
                    {androidSigningInfo?.packageName || 'com.aimanager.workstation'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const pkg = androidSigningInfo?.packageName || 'com.aimanager.workstation';
                    navigator.clipboard?.writeText(pkg).then(
                      () => onNotify('Copied Android Package Name'),
                      () => onNotify(`Package: ${pkg}`),
                    );
                  }}
                  className="px-2 py-1 rounded border border-slate-700 bg-slate-950 text-[11px] text-slate-200 hover:bg-slate-800 shrink-0"
                >
                  Copy
                </button>
              </div>
              <div className="bg-slate-900 border border-slate-800 rounded p-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500">APK Signing SHA-1</div>
                  <div className="font-mono text-[11px] text-cyan-300 break-all mt-0.5">
                    {androidSigningInfo?.sha1 || 'Reading certificate...'}
                  </div>
                </div>
                {androidSigningInfo?.sha1 && (
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(androidSigningInfo.sha1).then(
                        () => onNotify('Copied APK SHA-1 fingerprint'),
                        () => onNotify(`SHA-1: ${androidSigningInfo.sha1}`),
                      );
                    }}
                    className="px-2 py-1 rounded border border-slate-700 bg-slate-950 text-[11px] text-slate-200 hover:bg-slate-800 shrink-0"
                  >
                    Copy
                  </button>
                )}
              </div>
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              <a
                href={`https://console.cloud.google.com/apis/credentials/oauthclient?project=${encodeURIComponent(FIREBASE_PROJECT_ID || '')}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-cyan-500/40 bg-cyan-500/10 text-[11px] font-medium text-cyan-300 hover:bg-cyan-500/20"
              >
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                Create Android OAuth Client
              </a>
              <a
                href={`https://console.firebase.google.com/project/${encodeURIComponent(FIREBASE_PROJECT_ID || '')}/settings/general/android:${encodeURIComponent(androidSigningInfo?.packageName || 'com.aimanager.workstation')}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-slate-700 bg-slate-900 text-[11px] font-medium text-slate-200 hover:bg-slate-800"
              >
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                Firebase SHA-1 Settings
              </a>
              <a
                href={`https://console.cloud.google.com/auth/audience?project=${encodeURIComponent(FIREBASE_PROJECT_ID || '')}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-slate-700 bg-slate-900 text-[11px] font-medium text-slate-200 hover:bg-slate-800"
              >
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                OAuth Test Users
              </a>
            </div>
            <p className="text-[11px] text-slate-500">
              After saving in Google Cloud Console, wait 1–2 minutes and tap Sign in with Google again — no APK rebuild is required.
            </p>
          </div>
        )}
      </section>

      {/* Gemini Model Policy (Server-side key only, zero API key inputs) */}
      <section className="bg-slate-900/90 border border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Cpu className="w-5 h-5 text-cyan-400 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-semibold text-slate-100">Gemini Model Configuration</h3>
              <p className="text-xs text-slate-400">
                API credentials are managed strictly on the server via <span className="font-mono">GEMINI_API_KEY</span> (AI Studio Settings → Secrets or your host environment)—never stored in the browser or APK.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={checkingModel || backendOffline}
            onClick={() => void checkModelStatus(activeModel, false, true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-700 bg-slate-950 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checkingModel ? 'animate-spin' : ''}`} />
            {checkingModel ? 'Verifying...' : 'Verify Model'}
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

        {backendOffline ? (
          <div className="bg-slate-950 border border-amber-500/40 rounded p-3 text-xs text-amber-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              Connect your hosted AI Manager Backend Server URL above (with <span className="font-mono">GEMINI_API_KEY</span> set on that server) to verify models and run the AI Agent.
            </span>
          </div>
        ) : (
          modelStatus && (
            <div className="bg-slate-950 border border-slate-800 rounded p-3 text-xs font-mono space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Active Model: {modelStatus.activeModel}</span>
                <span className={modelStatus.available ? 'text-emerald-400' : 'text-amber-400'}>
                  {modelStatus.available ? 'Verified Available' : 'Server Configuration Required'}
                </span>
              </div>
              {modelStatus.error && <div className="text-amber-300 font-sans">{modelStatus.error}</div>}
            </div>
          )
        )}
      </section>

      {/* Workspace Defaults & Security */}
      <section className="bg-slate-900/90 border border-slate-800 rounded-lg p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <SlidersHorizontal className="w-5 h-5 text-cyan-400 shrink-0" />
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

      {/* Android APK Packaging & Remote Backend URL (shown at bottom when online) */}
      {!backendOffline && backendServerCard}
    </div>
  );
};
