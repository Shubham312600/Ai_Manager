import React, { useCallback, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Archive,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Code2,
  Crosshair,
  FolderOpen,
  GitBranch,
  History,
  Home,
  Mail,
  Menu,
  Monitor,
  Moon,
  Network,
  Package,
  Puzzle,
  Settings,
  Sparkles,
  Sun,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AgentClientAction,
  DestinationId,
  DetectedRuntime,
  ExecutionResult,
  FileEntry,
  ProjectAuditReport,
  StorageBreakdown,
  UserBookmark,
} from './types/workstation';
import {
  api,
  getWorkstationMode,
  isBackendUnavailableError,
  setCloudSyncUserId,
  syncCloudWorkspaceOnSignIn,
} from './services/api';
import { localWorkstation } from './services/localWorkstation';
import {
  completePendingRedirectSignIn,
  connectGoogleDrive,
  deleteCloudBookmark,
  disconnectGoogleDrive,
  fetchCloudBookmarks,
  fetchUserProfile,
  getDriveAccessToken,
  registerWithEmailAccount,
  saveCloudAuditSummary,
  saveCloudBookmark,
  signInWithEmailAccount,
  signInWithGoogleAccount,
  signOutAccount,
  subscribeAuth,
  syncUserProfile,
  testFirestoreConnection,
} from './services/firebaseClient';
import { HomeDashboard } from './components/HomeDashboard';
import { FileManagerView } from './components/FileManagerView';
import { CodeStudioView } from './components/CodeStudioView';
import { ApkStudioView } from './components/ApkStudioView';
import { AiAgentView } from './components/AiAgentView';
import { BuildTerminalLabView } from './components/BuildTerminalLabView';
import { ArchiveCloudView } from './components/ArchiveCloudView';
import { GitHubWorkspaceView } from './components/GitHubWorkspaceView';
import { GmailWorkspaceView } from './components/GmailWorkspaceView';
import { SystemSettingsView } from './components/SystemSettingsView';
import {
  applyTheme,
  getStoredTheme,
  saveThemePreference,
  subscribeSystemTheme,
  type ThemePreference,
} from './utils/theme';

interface NavGroup {
  label: string;
  items: { id: DestinationId; label: string; icon: React.ComponentType<{ className?: string }> }[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Workspace',
    items: [
      { id: 'home', label: 'Home', icon: Home },
      { id: 'files', label: 'File Manager', icon: FolderOpen },
      { id: 'archive', label: 'Archive Manager', icon: Archive },
    ],
  },
  {
    label: 'Engineering',
    items: [
      { id: 'code', label: 'Code Studio', icon: Code2 },
      { id: 'ai', label: 'AI Assistant', icon: Sparkles },
      { id: 'lab', label: 'Live Project Lab', icon: History },
      { id: 'build', label: 'Build Center', icon: Wrench },
      { id: 'terminal', label: 'Terminal', icon: Terminal },
    ],
  },
  {
    label: 'APK Studio',
    items: [
      { id: 'apk-workshop', label: 'APK Workshop', icon: Package },
      { id: 'apk-explorer', label: 'APK Explorer', icon: Crosshair },
    ],
  },
  {
    label: 'Cloud & System',
    items: [
      { id: 'drive', label: 'Google Drive', icon: Cloud },
      { id: 'git', label: 'GitHub & Git', icon: GitBranch },
      { id: 'gmail', label: 'Gmail', icon: Mail },
      { id: 'network', label: 'Network Storage', icon: Network },
      { id: 'plugins', label: 'Plugins', icon: Puzzle },
      { id: 'settings', label: 'Settings', icon: Settings },
    ],
  },
];

const LOCAL_BOOKMARKS_KEY = 'ai_manager_bookmarks_v1';
const LEGACY_DUMMY_BOOKMARK_IDS = new Set(['bm_pulse', 'bm_scripts', 'bm_apk']);

export default function App() {
  const [destination, setDestination] = useState<DestinationId>('home');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Shared workstation context
  const [overview, setOverview] = useState<{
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
  } | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [backendOffline, setBackendOffline] = useState(false);

  const [activeProject, setActiveProject] = useState('');
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [codeStudioMode, setCodeStudioMode] = useState<'editor' | 'preview' | 'hex' | 'compare' | 'registry'>('editor');
  const [activeApkPath, setActiveApkPath] = useState<string | null>(null);
  const [activeArchivePath, setActiveArchivePath] = useState<string | null>(null);
  const [aiInitialPrompt, setAiInitialPrompt] = useState<string | null>(null);
  const [dualPaneDefault, setDualPaneDefault] = useState(true);
  const [themePreference, setThemePreference] = useState<ThemePreference>(() => getStoredTheme());

  // Cloud Auth, Drive & Bookmarks
  const [user, setUser] = useState<User | null>(null);
  const [firestoreOnline, setFirestoreOnline] = useState(true);
  const [driveToken, setDriveToken] = useState<string | null>(getDriveAccessToken());
  const [workspaceAuthError, setWorkspaceAuthError] = useState<string | null>(null);
  const [bookmarks, setBookmarks] = useState<UserBookmark[]>(() => {
    try {
      const saved = localStorage.getItem(LOCAL_BOOKMARKS_KEY);
      if (!saved) return [];
      const parsed = JSON.parse(saved) as UserBookmark[];
      const cleaned = parsed.filter((b) => !LEGACY_DUMMY_BOOKMARK_IDS.has(b.id));
      if (cleaned.length !== parsed.length) {
        localStorage.setItem(LOCAL_BOOKMARKS_KEY, JSON.stringify(cleaned));
      }
      return cleaned;
    } catch {
      return [];
    }
  });

  // Toast notification
  const [toast, setToast] = useState<{ id: number; message: string; tone: 'info' | 'error' } | null>(null);

  const notify = useCallback((message: string, tone: 'info' | 'error' = 'info') => {
    const id = Date.now();
    setToast({ id, message, tone });
    window.setTimeout(() => {
      setToast((curr) => (curr && curr.id === id ? null : curr));
    }, 4500);
  }, []);

  const refreshOverview = useCallback(async () => {
    setLoadingOverview(true);
    try {
      const data = await api.getOverview();
      setOverview(data);
      setBackendOffline(getWorkstationMode() === 'local');
      setActiveProject((curr) => {
        if (curr && data.stats.projects.some((p) => p.path === curr)) return curr;
        return data.stats.projects[0]?.path ?? '';
      });
    } catch (err) {
      if (isBackendUnavailableError(err)) {
        setBackendOffline(true);
        setOverview(null);
      } else {
        notify(err instanceof Error ? err.message : 'Failed to load workstation overview', 'error');
      }
    } finally {
      setLoadingOverview(false);
    }
  }, [notify]);

  useEffect(() => {
    void refreshOverview();
    void testFirestoreConnection().then(setFirestoreOnline);
    void completePendingRedirectSignIn().then((res) => {
      if (res?.user) {
        setUser(res.user);
        if (res.driveToken) setDriveToken(res.driveToken);
        notify(`Signed in as ${res.user.email || res.user.displayName}`);
      }
    });
    const unsub = subscribeAuth((authUser) => {
      setUser(authUser);
      if (!authUser) {
        setCloudSyncUserId(null);
        setDriveToken(null);
        try {
          const localSaved = localStorage.getItem(LOCAL_BOOKMARKS_KEY);
          if (localSaved) {
            const parsed = JSON.parse(localSaved) as UserBookmark[];
            setBookmarks(parsed.filter((b) => !LEGACY_DUMMY_BOOKMARK_IDS.has(b.id)));
          }
        } catch {
          // ignore
        }
        return;
      }

      setCloudSyncUserId(authUser.uid);

      // Restore user preferences from Firestore without overwriting them
      void fetchUserProfile(authUser.uid)
        .then((profile) => {
          if (!profile) return;
          if (typeof profile.dualPaneDefault === 'boolean') {
            setDualPaneDefault(profile.dualPaneDefault);
          }
          if (profile.activeModel) {
            setOverview((prev) => (prev ? { ...prev, activeModel: profile.activeModel } : prev));
            void api.setGeminiModel(profile.activeModel).catch(() => {});
          }
        })
        .catch(() => {});

      // Sync cloud workspace files & APK records bidirectionally, then refresh workspace overview
      void syncCloudWorkspaceOnSignIn(authUser.uid)
        .then((syncRes) => {
          void refreshOverview();
          const totalRestored = syncRes.restoredFiles + syncRes.restoredApks;
          if (totalRestored > 0) {
            notify(
              `Synced ${syncRes.restoredFiles} file(s) and ${syncRes.restoredApks} APK record(s) from your account`,
            );
          }
        })
        .catch(() => {
          void refreshOverview();
        });

      // Merge cloud bookmarks with any guest local bookmarks so nothing is lost on sign-in
      void fetchCloudBookmarks(authUser.uid)
        .then((cloudBms) => {
          setBookmarks((prevLocal) => {
            const byPath = new Map<string, UserBookmark>();
            for (const bm of cloudBms) byPath.set(bm.path, bm);
            const missingInCloud: UserBookmark[] = [];
            for (const localBm of prevLocal) {
              if (!byPath.has(localBm.path)) {
                byPath.set(localBm.path, localBm);
                missingInCloud.push(localBm);
              }
            }
            for (const bm of missingInCloud) {
              void saveCloudBookmark(authUser.uid, bm).catch(() => {});
            }
            const merged = Array.from(byPath.values());
            try {
              localStorage.setItem(LOCAL_BOOKMARKS_KEY, JSON.stringify(merged));
            } catch {
              // ignore
            }
            return merged;
          });
        })
        .catch(() => {
          // Keep local bookmarks if Firestore read fails
        });
    });
    return unsub;
  }, [notify, refreshOverview]);

  useEffect(() => {
    applyTheme(themePreference);
    if (themePreference !== 'system') return;
    return subscribeSystemTheme(() => {
      applyTheme('system');
    });
  }, [themePreference]);

  const handleChangeTheme = useCallback(
    (next: ThemePreference) => {
      setThemePreference(next);
      saveThemePreference(next);
      applyTheme(next);
      const label = next === 'system' ? 'System' : next === 'light' ? 'Light' : 'Dark';
      notify(`Theme switched to ${label}`);
    },
    [notify],
  );

  const cycleTheme = useCallback(() => {
    const order: ThemePreference[] = ['dark', 'light', 'system'];
    const next = order[(order.indexOf(themePreference) + 1) % order.length];
    handleChangeTheme(next);
  }, [themePreference, handleChangeTheme]);

  const navigate = useCallback((dest: DestinationId) => {
    setDestination(dest);
    setMobileMenuOpen(false);
  }, []);

  const handleOpenInCodeStudio = useCallback(
    (filePath: string, mode: 'editor' | 'preview' | 'hex' | 'compare' | 'registry' = 'editor') => {
      setActiveFile(filePath);
      setCodeStudioMode(mode);
      navigate('code');
    },
    [navigate],
  );

  const handleOpenProject = useCallback(
    async (projectPath: string) => {
      setActiveProject(projectPath);
      try {
        const listing = await api.listFiles(projectPath);
        const preferred =
          listing.entries.find((e) => !e.isDirectory && /^index\.html$/i.test(e.name)) ??
          listing.entries.find((e) => !e.isDirectory && (e.mimeCategory === 'code' || e.mimeCategory === 'text'));
        if (preferred) {
          handleOpenInCodeStudio(preferred.path, 'editor');
          return;
        }
      } catch {
        // Fall through to File Manager if directory listing fails
      }
      navigate('files');
    },
    [handleOpenInCodeStudio, navigate],
  );

  const handleOpenInApk = useCallback(
    (apkPath: string, mode: 'workshop' | 'explorer' = 'workshop') => {
      setActiveApkPath(apkPath);
      navigate(mode === 'explorer' ? 'apk-explorer' : 'apk-workshop');
    },
    [navigate],
  );

  const handleAskAi = useCallback(
    (prompt: string) => {
      setAiInitialPrompt(prompt);
      navigate('ai');
    },
    [navigate],
  );

  const handleExecuteAgentActions = useCallback(
    (actions: AgentClientAction[]) => {
      for (const action of actions) {
        if (action.type === 'navigate') {
          navigate(action.destination);
          notify(`AI opened ${action.label.replace(/^Open\s+/i, '')}`);
        } else if (action.type === 'open_apk') {
          handleOpenInApk(action.apkPath, action.mode);
          notify(`AI opened ${action.apkPath.split('/').pop()} in APK ${action.mode === 'explorer' ? 'Explorer' : 'Workshop'}`);
        } else if (action.type === 'open_file') {
          handleOpenInCodeStudio(action.filePath, action.mode ?? 'editor');
          notify(`AI opened ${action.filePath.split('/').pop()} in Code Studio`);
        } else if (action.type === 'set_theme') {
          setThemePreference(action.theme);
          saveThemePreference(action.theme);
          applyTheme(action.theme);
          notify(`AI switched theme to ${action.theme}`);
        } else if (action.type === 'refresh_workspace') {
          void refreshOverview();
        }
      }
    },
    [handleOpenInApk, handleOpenInCodeStudio, navigate, notify, refreshOverview],
  );

  const handleAddBookmark = useCallback(
    (label: string, path: string, kind: 'folder' | 'file' | 'apk') => {
      const bm: UserBookmark = {
        id: `bm_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
        label,
        path,
        kind,
        createdAt: new Date().toISOString(),
      };
      setBookmarks((prev) => {
        const next = [bm, ...prev.filter((b) => b.path !== path)];
        try {
          localStorage.setItem(LOCAL_BOOKMARKS_KEY, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
      if (user) {
        void saveCloudBookmark(user.uid, bm).catch(() => {});
      }
      notify(`Bookmarked ${label}`);
    },
    [notify, user],
  );

  const handleRemoveBookmark = useCallback(
    (id: string) => {
      setBookmarks((prev) => {
        const next = prev.filter((b) => b.id !== id);
        try {
          localStorage.setItem(LOCAL_BOOKMARKS_KEY, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
      if (user) {
        void deleteCloudBookmark(user.uid, id).catch(() => {});
      }
    },
    [user],
  );

  const handleSignInGoogle = useCallback(async () => {
    try {
      const signedInUser = await signInWithGoogleAccount();
      if (signedInUser) {
        setUser(signedInUser);
        notify(`Signed in as ${signedInUser.email || signedInUser.displayName}`);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Google Sign-In cancelled or failed', 'error');
    }
  }, [notify]);

  const handleSignInEmail = useCallback(
    async (email: string, password: string) => {
      try {
        const signedInUser = await signInWithEmailAccount(email, password);
        setUser(signedInUser);
        notify(`Signed in as ${signedInUser.email || signedInUser.displayName}`);
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Email sign-in failed', 'error');
        throw err;
      }
    },
    [notify],
  );

  const handleRegisterEmail = useCallback(
    async (email: string, password: string) => {
      try {
        const signedInUser = await registerWithEmailAccount(email, password);
        setUser(signedInUser);
        notify(`Account created for ${signedInUser.email || signedInUser.displayName}`);
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Account creation failed', 'error');
        throw err;
      }
    },
    [notify],
  );

  const handleSignOut = useCallback(async () => {
    try {
      await signOutAccount();
      setUser(null);
      setDriveToken(null);
      setWorkspaceAuthError(null);
      notify('Signed out of account');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Sign-out failed', 'error');
    }
  }, [notify]);

  const handleConnectDrive = useCallback(async () => {
    setWorkspaceAuthError(null);
    try {
      const res = await connectGoogleDrive();
      if (res) {
        if (res.user) {
          setUser(res.user);
        }
        setDriveToken(res.accessToken);
        setWorkspaceAuthError(null);
        notify('Google Workspace (Drive & Gmail) connected for this session');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Workspace authorization failed';
      setWorkspaceAuthError(msg);
      notify(msg, 'error');
    }
  }, [notify]);

  const handleDisconnectDrive = useCallback(() => {
    disconnectGoogleDrive();
    setDriveToken(null);
    setWorkspaceAuthError(null);
    notify('Disconnected Google Drive session');
  }, [notify]);

  const handleModelChanged = useCallback(
    (nextModel: string) => {
      setOverview((prev) => (prev ? { ...prev, activeModel: nextModel } : prev));
      if (user) {
        void syncUserProfile(user, nextModel, dualPaneDefault).catch(() => {});
      }
    },
    [dualPaneDefault, user],
  );

  const handleAuditCompleted = useCallback(
    (report: ProjectAuditReport) => {
      void refreshOverview();
      if (user) {
        void saveCloudAuditSummary(user.uid, report).catch(() => {});
      }
    },
    [refreshOverview, user],
  );

  const activeNavItem = NAV_GROUPS.flatMap((g) => g.items).find((i) => i.id === destination);

  const renderSidebarContent = (isMobileDrawer: boolean) => (
    <div className="flex flex-col h-full bg-panel border-r border-slate-800/90 select-none">
      {/* Brand Header */}
      <div className="h-[52px] px-3.5 flex items-center justify-between border-b border-slate-800/90 shrink-0">
        <button
          type="button"
          onClick={() => navigate('home')}
          className="flex items-center gap-2.5 min-w-0 text-left"
        >
          <img
            src="/app-icon.png"
            alt="AI Manager icon"
            referrerPolicy="no-referrer"
            className="w-8 h-8 rounded-lg object-contain shrink-0"
          />
          {(!sidebarCollapsed || isMobileDrawer) && (
            <div className="min-w-0">
              <div className="text-sm font-semibold text-slate-100 tracking-tight truncate">AI Manager</div>
              <div className="text-[10px] font-mono text-slate-500 uppercase tracking-wider truncate">Dev &amp; APK Studio</div>
            </div>
          )}
        </button>

        {isMobileDrawer ? (
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setMobileMenuOpen(false)}
            className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        ) : (
          <button
            type="button"
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={() => setSidebarCollapsed((v) => !v)}
            className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
          >
            {sidebarCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
          </button>
        )}
      </div>

      {/* Navigation Groups */}
      <nav aria-label="Workstation navigation" className="flex-1 overflow-y-auto py-3 px-2 space-y-4">
        {NAV_GROUPS.map((group) => (
          <div key={group.label}>
            {(!sidebarCollapsed || isMobileDrawer) && (
              <div className="px-2.5 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                {group.label}
              </div>
            )}
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const isActive = destination === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={isActive ? 'page' : undefined}
                    title={sidebarCollapsed && !isMobileDrawer ? item.label : undefined}
                    onClick={() => navigate(item.id)}
                    className={`w-full flex items-center py-2 rounded-md text-xs font-medium transition-colors ${
                      sidebarCollapsed && !isMobileDrawer ? 'justify-center px-0' : 'gap-2.5 px-2.5'
                    } ${
                      isActive
                        ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                        : 'text-slate-300 hover:bg-slate-800/70 hover:text-slate-100 border border-transparent'
                    }`}
                  >
                    <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-cyan-400' : 'text-slate-400'}`} />
                    {(!sidebarCollapsed || isMobileDrawer) && <span className="truncate">{item.label}</span>}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Bottom Workspace Footprint */}
      {(!sidebarCollapsed || isMobileDrawer) && (
        <div className="p-3 border-t border-slate-800/90 text-[11px] font-mono text-slate-500 flex items-center justify-between">
          <span className="truncate">{backendOffline ? 'on-device mode' : overview?.activeModel || 'gemini-3.5-flash-lite'}</span>
          <span className="text-slate-400 tabular-nums shrink-0">
            {overview?.stats ? `${overview.stats.projectCount ?? 0} proj` : '...'}
          </span>
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-dvh h-dvh w-full bg-canvas text-slate-100 flex overflow-hidden safe-area-shell">
      {/* Desktop Persistent Sidebar */}
      <aside className={`hidden lg:block shrink-0 ${sidebarCollapsed ? 'w-[60px]' : 'w-[248px]'}`}>
        {renderSidebarContent(false)}
      </aside>

      {/* Mobile Drawer Overlay */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-[264px] max-w-[82vw] h-full">{renderSidebarContent(true)}</div>
          <button
            type="button"
            aria-label="Dismiss navigation drawer"
            onClick={() => setMobileMenuOpen(false)}
            className="flex-1 bg-slate-950/75"
          />
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        {/* Clean 3-Zone Top Header Bar */}
        <header className="h-[52px] bg-panel border-b border-slate-800/90 px-4 flex items-center justify-between gap-3 shrink-0">
          {/* Zone 1: Mobile toggle + Active view title */}
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 rounded text-slate-300 hover:bg-slate-800 shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="text-sm font-semibold text-slate-100 truncate">
              {activeNavItem?.label || 'AI Manager'}
            </h1>
          </div>

          {/* Zone 2: Active Workspace Context */}
          <div className="hidden md:flex items-center gap-2 text-xs font-mono text-slate-400 min-w-0 truncate">
            <span className="truncate">{activeFile || activeApkPath || activeProject || 'workspace'}</span>
          </div>

          {/* Zone 3: Theme Switcher, Primary Action & Account */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={cycleTheme}
              aria-label={`Theme: ${themePreference}. Click to switch theme`}
              title={`Theme: ${themePreference.charAt(0).toUpperCase() + themePreference.slice(1)} (click to cycle Dark / Light / System)`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-900 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              {themePreference === 'dark' ? (
                <Moon className="w-3.5 h-3.5 text-cyan-400" />
              ) : themePreference === 'light' ? (
                <Sun className="w-3.5 h-3.5 text-amber-400" />
              ) : (
                <Monitor className="w-3.5 h-3.5 text-cyan-400" />
              )}
              <span className="hidden sm:inline capitalize">{themePreference}</span>
            </button>
            {destination !== 'ai' && (
              <button
                type="button"
                onClick={() => navigate('ai')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400 whitespace-nowrap shrink-0"
              >
                <Sparkles className="w-3.5 h-3.5" />
                AI Agent
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate('settings')}
              className="px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-900 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              {user ? user.displayName?.split(' ')[0] || 'Account' : 'Sign In'}
            </button>
          </div>
        </header>

        {/* Active Module Viewport */}
        <main className="flex-1 overflow-y-auto overflow-x-hidden">
          {destination === 'home' && (
            <HomeDashboard
              loading={loadingOverview}
              backendOffline={backendOffline}
              overview={overview}
              onNavigate={navigate}
              onOpenProject={handleOpenProject}
              onInspectApk={(apkPath) => handleOpenInApk(apkPath, 'workshop')}
              onRetryBackend={() => void refreshOverview()}
            />
          )}

          {destination === 'files' && (
            <FileManagerView
              initialDualPane={dualPaneDefault}
              bookmarks={bookmarks}
              onAddBookmark={handleAddBookmark}
              onRemoveBookmark={handleRemoveBookmark}
              onOpenInCodeStudio={(p) => handleOpenInCodeStudio(p, 'editor')}
              onOpenInHex={(p) => handleOpenInCodeStudio(p, 'hex')}
              onOpenInArchive={(p) => {
                setActiveArchivePath(p);
                navigate('archive');
              }}
              onOpenInApk={(p, mode) => handleOpenInApk(p, mode ?? 'workshop')}
              onWorkspaceMutated={() => void refreshOverview()}
              onNotify={notify}
            />
          )}

          {destination === 'code' && (
            <CodeStudioView
              initialFilePath={activeFile}
              initialMode={codeStudioMode}
              runtimes={overview?.runtimes || []}
              onActiveFileChange={setActiveFile}
              onAskAiAboutFile={(path) => handleAskAi(`Inspect ${path} and suggest concrete fixes or improvements.`)}
              onWorkspaceMutated={() => void refreshOverview()}
              onNotify={notify}
            />
          )}

          {(destination === 'apk-workshop' || destination === 'apk-explorer') && (
            <ApkStudioView
              mode={destination === 'apk-explorer' ? 'explorer' : 'workshop'}
              initialApkPath={activeApkPath}
              onActiveApkChange={setActiveApkPath}
              onModeSwitch={(m) => navigate(m === 'explorer' ? 'apk-explorer' : 'apk-workshop')}
              onOpenInHex={(p) => handleOpenInCodeStudio(p, 'hex')}
              onAskAiAboutTrace={handleAskAi}
              onWorkspaceMutated={() => void refreshOverview()}
              onNotify={notify}
            />
          )}

          {destination === 'ai' && (
            <AiAgentView
              userId={user?.uid ?? null}
              initialPrompt={aiInitialPrompt}
              onConsumeInitialPrompt={() => setAiInitialPrompt(null)}
              activeFile={activeFile}
              activeProject={activeProject}
              activeApk={activeApkPath}
              availableApks={Array.from(
                new Set([
                  ...(overview?.stats?.apks?.map((a) => a.path) ?? []),
                  ...localWorkstation.listApks().apks.map((a) => a.path),
                ]),
              )}
              currentDestination={destination}
              themePreference={themePreference}
              backendOffline={backendOffline}
              onOpenSettings={() => navigate('settings')}
              onExecuteClientActions={handleExecuteAgentActions}
              onPatchApplied={() => void refreshOverview()}
              onAuditCompleted={handleAuditCompleted}
              onModelChanged={handleModelChanged}
              onNotify={notify}
            />
          )}

          {(destination === 'build' || destination === 'terminal' || destination === 'lab') && (
            <BuildTerminalLabView
              mode={destination}
              activeProject={activeProject}
              projects={overview?.stats?.projects || []}
              runtimes={overview?.runtimes || []}
              onSelectProject={setActiveProject}
              onOpenInCodeStudio={(p, m) => handleOpenInCodeStudio(p, m || 'editor')}
              onAskAi={handleAskAi}
              onWorkspaceMutated={() => void refreshOverview()}
              onNotify={notify}
            />
          )}

          {(destination === 'archive' || destination === 'drive' || destination === 'network') && (
            <ArchiveCloudView
              mode={destination}
              initialArchivePath={activeArchivePath}
              userId={user?.uid ?? null}
              accountEmail={user?.email ?? null}
              driveAccessToken={driveToken}
              onConnectDrive={handleConnectDrive}
              onDisconnectDrive={handleDisconnectDrive}
              onOpenInApk={(p) => handleOpenInApk(p, 'workshop')}
              onWorkspaceMutated={() => void refreshOverview()}
              onNotify={notify}
            />
          )}

          {destination === 'git' && (
            <GitHubWorkspaceView
              backendOffline={backendOffline}
              onAskAiAboutRepo={handleAskAi}
              onOpenImportedFolder={(projectPath) => {
                setActiveProject(projectPath);
                navigate('files');
              }}
              onWorkspaceMutated={() => void refreshOverview()}
              onNotify={notify}
            />
          )}

          {destination === 'gmail' && (
            <GmailWorkspaceView
              workspaceAccessToken={driveToken}
              onConnectWorkspace={handleConnectDrive}
              onDisconnectWorkspace={handleDisconnectDrive}
              onNotify={notify}
            />
          )}

          {(destination === 'plugins' || destination === 'settings') && (
            <SystemSettingsView
              mode={destination}
              user={user}
              firestoreOnline={firestoreOnline}
              backendOffline={backendOffline}
              driveConnected={Boolean(driveToken)}
              workspaceAuthError={workspaceAuthError}
              onClearWorkspaceAuthError={() => setWorkspaceAuthError(null)}
              activeModel={overview?.activeModel || 'gemini-3.5-flash-lite'}
              dualPaneDefault={dualPaneDefault}
              themePreference={themePreference}
              onChangeTheme={handleChangeTheme}
              onToggleDualPaneDefault={(next) => {
                setDualPaneDefault(next);
                if (user) {
                  void syncUserProfile(user, overview?.activeModel || 'gemini-3.5-flash-lite', next).catch(() => {});
                }
              }}
              onSignInGoogle={handleSignInGoogle}
              onSignInEmail={handleSignInEmail}
              onRegisterEmail={handleRegisterEmail}
              onSignOut={handleSignOut}
              onConnectDrive={handleConnectDrive}
              onDisconnectDrive={handleDisconnectDrive}
              onModelChanged={handleModelChanged}
              onBackendUrlChanged={() => void refreshOverview()}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      {/* Transient Toast Notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-4 right-4 z-50 max-w-md px-4 py-2.5 rounded-md border text-xs font-medium shadow-lg flex items-center gap-3 ${
            toast.tone === 'error'
              ? 'bg-rose-950 border-rose-500/60 text-rose-100'
              : 'bg-slate-900 border-cyan-500/50 text-slate-100'
          }`}
        >
          <span>{toast.message}</span>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setToast(null)}
            className="text-slate-400 hover:text-white shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
