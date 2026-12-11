import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronRight,
  Code2,
  Download,
  ExternalLink,
  FileCode2,
  Folder,
  GitBranch,
  GitFork,
  Globe,
  Lock,
  LogOut,
  RefreshCw,
  Search,
  Sparkles,
  Star,
} from 'lucide-react';
import type {
  GitHubRepoContentItem,
  GitHubRepoSummary,
  GitHubStatusResponse,
} from '../types/workstation';
import { api, formatBytes } from '../services/api';

interface GitHubWorkspaceViewProps {
  backendOffline: boolean;
  onAskAiAboutRepo: (prompt: string) => void;
  onOpenImportedFolder: (projectPath: string) => void;
  onWorkspaceMutated: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

const POPULAR_PUBLIC_REPOS = [
  'skylot/jadx',
  'iBotPeaches/Apktool',
  'facebook/react',
  'vitejs/vite',
];

export const GitHubWorkspaceView: React.FC<GitHubWorkspaceViewProps> = ({
  backendOffline,
  onAskAiAboutRepo,
  onOpenImportedFolder,
  onWorkspaceMutated,
  onNotify,
}) => {
  const [status, setStatus] = useState<GitHubStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [activeTab, setActiveTab] = useState<'public' | 'mine'>('public');

  // Connected user repos
  const [myRepos, setMyRepos] = useState<GitHubRepoSummary[]>([]);
  const [loadingMyRepos, setLoadingMyRepos] = useState(false);

  // Public search & direct owner/repo opener
  const [searchQuery, setSearchQuery] = useState('');
  const [directRepoInput, setDirectRepoInput] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<GitHubRepoSummary[]>([]);
  const [searchTotal, setSearchTotal] = useState<number | null>(null);

  // Active inspected repository & file viewer
  const [inspectedRepo, setInspectedRepo] = useState<GitHubRepoSummary | null>(null);
  const [currentDir, setCurrentDir] = useState('');
  const [currentRef, setCurrentRef] = useState('');
  const [entries, setEntries] = useState<GitHubRepoContentItem[]>([]);
  const [readmeSnippet, setReadmeSnippet] = useState<string | null>(null);
  const [loadingRepo, setLoadingRepo] = useState(false);

  const [selectedFile, setSelectedFile] = useState<{
    fullName: string;
    path: string;
    size: number;
    content: string;
    truncated: boolean;
  } | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [importingRepo, setImportingRepo] = useState(false);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const refreshStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const next = await api.githubStatus();
      setStatus(next);
      if (next.connected) {
        setLoadingMyRepos(true);
        try {
          const { repos } = await api.listMyGitHubRepos(40);
          setMyRepos(repos);
        } catch {
          // keep empty if transient error
        } finally {
          setLoadingMyRepos(false);
        }
      } else {
        setMyRepos([]);
      }
    } catch {
      setStatus({
        connected: false,
        configured: false,
        redirectUri: `${window.location.origin}/auth/callback`,
        user: null,
      });
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  // Listen strictly for OAuth popup completion messages from our own origin & popup window
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (popupRef.current && event.source !== popupRef.current) return;
      const data = event.data as { type?: string; message?: string; login?: string } | null;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'GITHUB_AUTH_SUCCESS') {
        if (pollTimerRef.current) {
          window.clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        popupRef.current = null;
        setConnecting(false);
        onNotify(`Connected GitHub account${data.login ? ` @${data.login}` : ''}.`);
        setActiveTab('mine');
        void refreshStatus();
      } else if (data.type === 'GITHUB_AUTH_ERROR') {
        if (pollTimerRef.current) {
          window.clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        popupRef.current = null;
        setConnecting(false);
        onNotify(data.message || 'GitHub sign-in failed.', 'error');
      }
    };
    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [onNotify, refreshStatus]);

  const handleConnectGitHub = async () => {
    setConnecting(true);
    try {
      const authData = await api.githubAuthUrl();
      if (!authData.configured || !authData.url) {
        setConnecting(false);
        onNotify(
          authData.message ||
            'Add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in Settings -> Secrets to enable GitHub OAuth sign-in.',
          'error',
        );
        return;
      }
      const popup = window.open(
        authData.url,
        'github_oauth_popup',
        'width=600,height=720,noopener=no,noreferrer=no',
      );
      if (!popup) {
        setConnecting(false);
        onNotify('Popup was blocked by the browser. Allow popups for this site and try again.', 'error');
        return;
      }
      popupRef.current = popup;
      if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = window.setInterval(() => {
        if (!popupRef.current || popupRef.current.closed) {
          if (pollTimerRef.current) {
            window.clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
          }
          popupRef.current = null;
          setConnecting(false);
          void refreshStatus();
        }
      }, 600);
    } catch (err) {
      setConnecting(false);
      onNotify(err instanceof Error ? err.message : 'Failed to start GitHub OAuth', 'error');
    }
  };

  const handleDisconnectGitHub = async () => {
    try {
      await api.githubLogout();
      setMyRepos([]);
      await refreshStatus();
      onNotify('Disconnected GitHub account.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to disconnect GitHub', 'error');
    }
  };

  const handleInspectRepo = useCallback(
    async (repoName: string, dirPath = '', ref?: string) => {
      const target = repoName.trim();
      if (!target) return;
      setLoadingRepo(true);
      setSelectedFile(null);
      try {
        const res = await api.inspectGitHubRepo(target, dirPath, ref);
        setInspectedRepo(res.repo);
        setCurrentDir(res.dirPath);
        setCurrentRef(res.ref);
        setEntries(res.entries);
        if (!dirPath) setReadmeSnippet(res.readmeSnippet);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Failed to inspect repository', 'error');
      } finally {
        setLoadingRepo(false);
      }
    },
    [onNotify],
  );

  const handleSearchPublic = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) return;
    // If the user typed owner/repo directly, open it right away AND search
    if (/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(q)) {
      void handleInspectRepo(q);
    }
    setSearching(true);
    try {
      const res = await api.searchPublicGitHubRepos(q, 15);
      setSearchResults(res.repos);
      setSearchTotal(res.totalCount);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'GitHub public search failed', 'error');
    } finally {
      setSearching(false);
    }
  };

  const handleOpenFile = async (filePath: string) => {
    if (!inspectedRepo) return;
    setLoadingFile(true);
    try {
      const data = await api.readGitHubFile(inspectedRepo.fullName, filePath, currentRef || undefined);
      setSelectedFile(data);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to read repository file', 'error');
    } finally {
      setLoadingFile(false);
    }
  };

  const handleImportRepo = async () => {
    if (!inspectedRepo) return;
    if (backendOffline) {
      onNotify('Importing full repositories into workspace/projects requires the server backend to be connected.', 'error');
      return;
    }
    setImportingRepo(true);
    try {
      const imported = await api.importGitHubRepo(inspectedRepo.fullName, currentRef || undefined);
      onWorkspaceMutated();
      onNotify(
        `Imported ${imported.importedFiles.length} files from ${imported.fullName} into ${imported.targetDir}.`,
      );
      onOpenImportedFolder(imported.targetDir);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to import repository', 'error');
    } finally {
      setImportingRepo(false);
    }
  };

  const breadcrumbs = currentDir ? currentDir.split('/').filter(Boolean) : [];

  return (
    <div className="p-6 lg:p-8 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-100 tracking-tight flex items-center gap-2">
            <GitBranch className="w-5 h-5 text-cyan-400" />
            GitHub &amp; Public Git Repositories
          </h2>
          <p className="text-sm text-slate-400 mt-1">
            Connect your GitHub account for private &amp; owned repos, or search and inspect any public GitHub repo by name — directly accessible by the AI Assistant too.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refreshStatus()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-700 bg-slate-900 text-xs font-medium text-slate-200 hover:bg-slate-800"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingStatus ? 'animate-spin' : ''}`} />
          Refresh Status
        </button>
      </div>

      {/* GitHub Account Connection Bar */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        {status?.connected && status.user ? (
          <>
            <div className="flex items-center gap-3 min-w-0">
              {status.user.avatarUrl && (
                <img
                  src={status.user.avatarUrl}
                  alt={status.user.login}
                  className="w-9 h-9 rounded-full border border-slate-700 shrink-0"
                />
              )}
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-100 truncate">
                  {status.user.name || status.user.login}{' '}
                  <span className="font-mono text-xs text-cyan-400">@{status.user.login}</span>
                </div>
                <div className="text-xs text-slate-400">
                  Connected via OAuth · {status.user.publicRepos} public / {status.user.privateRepos} private repos · AI tools unlocked
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  onAskAiAboutRepo(
                    `List my connected GitHub repositories and inspect the most recently updated repository.`,
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-cyan-500/40 bg-cyan-500/10 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Ask AI about My Repos
              </button>
              <button
                type="button"
                onClick={() => void handleDisconnectGitHub()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-rose-500/40 bg-rose-500/10 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
              >
                <LogOut className="w-3.5 h-3.5" />
                Disconnect
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="space-y-1 min-w-0">
              <div className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <Lock className="w-4 h-4 text-slate-400" />
                Connect Your GitHub Account (Optional for Public Repos)
              </div>
              <p className="text-xs text-slate-400 max-w-2xl">
                Public GitHub repositories work immediately below without logging in. Connect your GitHub account via OAuth to access your private repositories and higher API rate limits.
                {status && !status.configured && (
                  <span className="block mt-1 font-mono text-[11px] text-amber-300">
                    Setup needed for account sign-in: Add GITHUB_CLIENT_ID &amp; GITHUB_CLIENT_SECRET in Settings &rarr; Secrets and register callback URL: {status.redirectUri}
                  </span>
                )}
              </p>
            </div>
            <button
              type="button"
              disabled={connecting || backendOffline}
              onClick={() => void handleConnectGitHub()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400 disabled:opacity-50 shrink-0"
            >
              <GitBranch className="w-3.5 h-3.5" />
              {connecting ? 'Waiting for GitHub...' : 'Connect GitHub Account'}
            </button>
          </>
        )}
      </div>

      {/* Mode Switch Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveTab('public')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-semibold border transition-colors ${
            activeTab === 'public'
              ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-300'
              : 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800'
          }`}
        >
          <Globe className="w-3.5 h-3.5" />
          Public Repo Explorer
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('mine')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-semibold border transition-colors ${
            activeTab === 'mine'
              ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-300'
              : 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800'
          }`}
        >
          <Lock className="w-3.5 h-3.5" />
          My GitHub Repos ({myRepos.length})
        </button>
      </div>

      {/* Main Split Grid: Repo List/Search (Left) + Repo Browser & Code Viewer (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left column: Public Search OR Connected Repos */}
        <div className="lg:col-span-5 space-y-4">
          {activeTab === 'public' ? (
            <div className="bg-slate-900/90 border border-slate-800 rounded-lg p-4 space-y-4">
              <form onSubmit={(e) => void handleSearchPublic(e)} className="space-y-2">
                <label htmlFor="github-public-search" className="block text-xs font-medium text-slate-300">
                  Search Public GitHub Repositories
                </label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="github-public-search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="e.g. jadx, apktool, facebook/react..."
                      className="w-full bg-slate-950 border border-slate-700 rounded pl-8 pr-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={searching}
                    className="px-3 py-1.5 rounded bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400 disabled:opacity-50"
                  >
                    {searching ? 'Searching...' : 'Search'}
                  </button>
                </div>
              </form>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleInspectRepo(directRepoInput);
                }}
                className="space-y-1.5 border-t border-slate-800 pt-3"
              >
                <label htmlFor="github-direct-repo" className="block text-xs font-medium text-slate-300">
                  Open Directly by Repo Name or URL
                </label>
                <div className="flex gap-2">
                  <input
                    id="github-direct-repo"
                    value={directRepoInput}
                    onChange={(e) => setDirectRepoInput(e.target.value)}
                    placeholder="owner/repo or https://github.com/owner/repo"
                    className="flex-1 bg-slate-950 border border-slate-700 rounded px-3 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                  />
                  <button
                    type="submit"
                    disabled={loadingRepo || !directRepoInput.trim()}
                    className="px-3 py-1.5 rounded border border-cyan-500/40 bg-cyan-500/10 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-40"
                  >
                    Open
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {POPULAR_PUBLIC_REPOS.map((slug) => (
                    <button
                      key={slug}
                      type="button"
                      onClick={() => {
                        setDirectRepoInput(slug);
                        void handleInspectRepo(slug);
                      }}
                      className="px-2 py-0.5 rounded border border-slate-800 bg-slate-950 text-[11px] font-mono text-slate-400 hover:border-cyan-500/50 hover:text-cyan-300"
                    >
                      {slug}
                    </button>
                  ))}
                </div>
              </form>

              {searchResults.length > 0 && (
                <div className="space-y-2 border-t border-slate-800 pt-3">
                  <div className="text-[11px] uppercase tracking-wider text-slate-500">
                    Search Results ({searchTotal?.toLocaleString() ?? searchResults.length} matched)
                  </div>
                  <div className="divide-y divide-slate-800/80 border border-slate-800 rounded bg-slate-950/60 max-h-96 overflow-y-auto">
                    {searchResults.map((repo) => (
                      <button
                        key={repo.fullName}
                        type="button"
                        onClick={() => void handleInspectRepo(repo.fullName)}
                        className={`w-full text-left p-3 hover:bg-slate-800/60 transition-colors ${
                          inspectedRepo?.fullName === repo.fullName ? 'bg-slate-800/80' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs font-semibold text-cyan-300 truncate">{repo.fullName}</span>
                          <span className="inline-flex items-center gap-1 text-[11px] font-mono text-amber-300 shrink-0 tabular-nums">
                            <Star className="w-3 h-3" />
                            {repo.stars.toLocaleString()}
                          </span>
                        </div>
                        {repo.description && (
                          <p className="text-xs text-slate-400 mt-1 line-clamp-2">{repo.description}</p>
                        )}
                        <div className="flex items-center gap-3 mt-1.5 text-[11px] font-mono text-slate-500">
                          {repo.language && <span>{repo.language}</span>}
                          <span className="inline-flex items-center gap-1">
                            <GitFork className="w-3 h-3" />
                            {repo.forks.toLocaleString()}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="bg-slate-900/90 border border-slate-800 rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-100">Connected Account Repositories</h3>
                {status?.connected && (
                  <button
                    type="button"
                    onClick={() => void refreshStatus()}
                    className="text-xs text-cyan-400 hover:text-cyan-300"
                  >
                    Reload
                  </button>
                )}
              </div>
              {!status?.connected ? (
                <div className="p-6 text-center text-xs text-slate-400 space-y-3">
                  <p>Connect your GitHub account above to browse and import your personal or private repositories.</p>
                </div>
              ) : loadingMyRepos ? (
                <div className="p-6 text-center text-xs text-slate-400">Loading your GitHub repositories...</div>
              ) : myRepos.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">No repositories found for this GitHub account.</div>
              ) : (
                <div className="divide-y divide-slate-800/80 border border-slate-800 rounded bg-slate-950/60 max-h-[520px] overflow-y-auto">
                  {myRepos.map((repo) => (
                    <button
                      key={repo.fullName}
                      type="button"
                      onClick={() => void handleInspectRepo(repo.fullName)}
                      className={`w-full text-left p-3 hover:bg-slate-800/60 transition-colors ${
                        inspectedRepo?.fullName === repo.fullName ? 'bg-slate-800/80' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-semibold text-cyan-300 truncate">{repo.fullName}</span>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-slate-700 text-slate-300">
                          {repo.private ? 'Private' : 'Public'}
                        </span>
                      </div>
                      {repo.description && (
                        <p className="text-xs text-slate-400 mt-1 line-clamp-2">{repo.description}</p>
                      )}
                      <div className="flex items-center gap-3 mt-1 text-[11px] font-mono text-slate-500">
                        <span>{repo.defaultBranch}</span>
                        {repo.language && <span>{repo.language}</span>}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right column: Inspected Repo Browser & Code Viewer */}
        <div className="lg:col-span-7 space-y-4">
          {inspectedRepo ? (
            <div className="bg-slate-900/90 border border-slate-800 rounded-lg overflow-hidden">
              <div className="p-4 border-b border-slate-800 flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-sm font-semibold font-mono text-slate-100">{inspectedRepo.fullName}</h3>
                    <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-slate-950 border border-slate-700 text-slate-300">
                      {currentRef || inspectedRepo.defaultBranch}
                    </span>
                    <a
                      href={inspectedRepo.htmlUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-slate-400 hover:text-cyan-300"
                      title="Open on GitHub"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                  {inspectedRepo.description && (
                    <p className="text-xs text-slate-400">{inspectedRepo.description}</p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onAskAiAboutRepo(
                        `Inspect the GitHub repository ${inspectedRepo.fullName}: review its structure, README, key source files, and architecture.`,
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-cyan-500/40 bg-cyan-500/10 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Ask AI about Repo
                  </button>
                  <button
                    type="button"
                    disabled={importingRepo || backendOffline}
                    onClick={() => void handleImportRepo()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400 disabled:opacity-40"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {importingRepo ? 'Importing...' : 'Import to Workspace'}
                  </button>
                </div>
              </div>

              {/* Breadcrumbs */}
              <div className="px-4 py-2 bg-slate-950/60 border-b border-slate-800 flex items-center gap-1 text-xs font-mono flex-wrap">
                <button
                  type="button"
                  onClick={() => void handleInspectRepo(inspectedRepo.fullName, '', currentRef)}
                  className="text-cyan-400 hover:underline"
                >
                  {inspectedRepo.name}
                </button>
                {breadcrumbs.map((seg, idx) => {
                  const subPath = breadcrumbs.slice(0, idx + 1).join('/');
                  return (
                    <React.Fragment key={subPath}>
                      <ChevronRight className="w-3 h-3 text-slate-600" />
                      <button
                        type="button"
                        onClick={() => void handleInspectRepo(inspectedRepo.fullName, subPath, currentRef)}
                        className="text-slate-300 hover:text-cyan-300"
                      >
                        {seg}
                      </button>
                    </React.Fragment>
                  );
                })}
              </div>

              {/* Entries List */}
              {loadingRepo ? (
                <div className="p-8 text-center text-xs text-slate-400">Loading repository tree...</div>
              ) : (
                <div className="divide-y divide-slate-800/70 max-h-72 overflow-y-auto">
                  {entries.map((item) => (
                    <button
                      key={item.path}
                      type="button"
                      onClick={() => {
                        if (item.type === 'dir') {
                          void handleInspectRepo(inspectedRepo.fullName, item.path, currentRef);
                        } else {
                          void handleOpenFile(item.path);
                        }
                      }}
                      className="w-full text-left px-4 py-2 text-xs flex items-center justify-between gap-2 hover:bg-slate-800/50"
                    >
                      <span className="flex items-center gap-2 font-mono text-slate-200 truncate">
                        {item.type === 'dir' ? (
                          <Folder className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                        ) : (
                          <FileCode2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        )}
                        <span className="truncate">{item.name}</span>
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 shrink-0 tabular-nums">
                        {item.type === 'dir' ? 'dir' : formatBytes(item.size)}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {/* File Viewer OR README Preview */}
              {loadingFile ? (
                <div className="p-6 border-t border-slate-800 text-xs text-slate-400">Reading file from GitHub...</div>
              ) : selectedFile ? (
                <div className="border-t border-slate-800">
                  <div className="px-4 py-2 bg-slate-950 flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono text-cyan-300 flex items-center gap-1.5 truncate">
                      <Code2 className="w-3.5 h-3.5 shrink-0" />
                      {selectedFile.path} ({formatBytes(selectedFile.size)})
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        onAskAiAboutRepo(
                          `Read and explain ${selectedFile.path} from GitHub repo ${selectedFile.fullName}, highlighting key logic and any bugs.`,
                        )
                      }
                      className="text-[11px] text-cyan-300 hover:underline shrink-0"
                    >
                      Ask AI about this file
                    </button>
                  </div>
                  <pre className="p-4 text-[11px] font-mono text-slate-200 bg-slate-950/90 overflow-x-auto max-h-96 leading-relaxed">
                    {selectedFile.content}
                  </pre>
                </div>
              ) : readmeSnippet ? (
                <div className="border-t border-slate-800">
                  <div className="px-4 py-2 bg-slate-950 text-[11px] uppercase tracking-wider text-slate-400">
                    README Preview
                  </div>
                  <pre className="p-4 text-xs font-mono text-slate-300 bg-slate-950/70 whitespace-pre-wrap overflow-x-auto max-h-72 leading-relaxed">
                    {readmeSnippet}
                  </pre>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="bg-slate-900/90 border border-slate-800 rounded-lg p-10 text-center space-y-2">
              <GitBranch className="w-8 h-8 text-slate-600 mx-auto" />
              <div className="text-sm font-medium text-slate-200">Select or Search a GitHub Repository</div>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                Search any public repo by name (e.g. <span className="font-mono text-cyan-300">skylot/jadx</span>), pick a quick repo on the left, or connect your GitHub account to browse your own repositories. You can also ask the AI Assistant to inspect or import any public GitHub repo by name.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
