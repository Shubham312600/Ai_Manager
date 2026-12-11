import crypto from 'node:crypto';
import path from 'node:path';
import { writeTextFile } from './workspaceFs.ts';

export const OAUTH_NONCE_COOKIE = 'oauth_state_nonce';
export const OAUTH_SESSION_COOKIE = 'oauth_session';

const STATE_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const GITHUB_API_BASE = 'https://api.github.com';
const GITHUB_OAUTH_AUTHORIZE = 'https://github.com/login/oauth/authorize';
const GITHUB_OAUTH_TOKEN = 'https://github.com/login/oauth/access_token';
const MAX_IMPORT_FILES = 60;
const MAX_IMPORT_FILE_BYTES = 512 * 1024;
const MAX_IMPORT_TOTAL_BYTES = 6 * 1024 * 1024;

interface PendingStateEntry {
  nonceHashHex: string;
  expiresAt: number;
}

interface GitHubSessionEntry {
  accessToken: string;
  scope: string;
  createdAt: number;
  expiresAt: number;
  user?: GitHubUserProfile;
}

export interface GitHubUserProfile {
  login: string;
  name: string | null;
  avatarUrl: string;
  htmlUrl: string;
  publicRepos: number;
  privateRepos: number;
}

export interface GitHubRepoSummary {
  fullName: string;
  name: string;
  owner: string;
  description: string | null;
  private: boolean;
  htmlUrl: string;
  defaultBranch: string;
  language: string | null;
  stars: number;
  forks: number;
  updatedAt: string;
  topics: string[];
}

export interface GitHubRepoContentItem {
  name: string;
  path: string;
  type: 'file' | 'dir' | 'symlink' | 'submodule';
  size: number;
  htmlUrl: string | null;
}

const g = globalThis as unknown as {
  __aiManagerGitHubPendingStates?: Map<string, PendingStateEntry>;
  __aiManagerGitHubSessions?: Map<string, GitHubSessionEntry>;
};

const pendingStates: Map<string, PendingStateEntry> =
  g.__aiManagerGitHubPendingStates ?? (g.__aiManagerGitHubPendingStates = new Map());
const sessions: Map<string, GitHubSessionEntry> =
  g.__aiManagerGitHubSessions ?? (g.__aiManagerGitHubSessions = new Map());

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function pruneMaps() {
  const now = Date.now();
  for (const [k, v] of pendingStates.entries()) {
    if (v.expiresAt <= now) pendingStates.delete(k);
  }
  for (const [k, v] of sessions.entries()) {
    if (v.expiresAt <= now) sessions.delete(k);
  }
}

export function getAppUrl(): string {
  const raw = (process.env['APP_URL'] || '').trim();
  if (!raw) {
    return `http://localhost:${Number(process.env['PORT']) || 3000}`;
  }
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  try {
    return new URL(getAppUrl()).origin;
  } catch {
    return `http://localhost:${Number(process.env['PORT']) || 3000}`;
  }
}

export function getRedirectUri(): string {
  return `${getAppUrl()}/auth/callback`;
}

export function isAllowedRequestOrigin(originHeader?: string | null): boolean {
  if (!originHeader) return false;
  let parsed: string;
  try {
    parsed = new URL(originHeader.trim()).origin;
  } catch {
    return false;
  }
  const expected = getExpectedOrigin();
  if (parsed === expected) return true;
  // Allow localhost:3000 during local verification when APP_URL is unset or points to preview
  const port = Number(process.env['PORT']) || 3000;
  if (parsed === `http://localhost:${port}` || parsed === `http://127.0.0.1:${port}`) {
    return true;
  }
  return false;
}

export function isGitHubOAuthConfigured(): boolean {
  return Boolean(process.env['GITHUB_CLIENT_ID']?.trim() && process.env['GITHUB_CLIENT_SECRET']?.trim());
}

export function createOAuthState(): { state: string; nonce: string } {
  pruneMaps();
  const state = crypto.randomBytes(32).toString('base64url');
  const nonce = crypto.randomBytes(32).toString('base64url');
  pendingStates.set(state, {
    nonceHashHex: sha256Hex(nonce),
    expiresAt: Date.now() + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function consumeOAuthState(state: string | undefined, nonce: string | undefined): boolean {
  pruneMaps();
  if (!state || !nonce) return false;
  const entry = pendingStates.get(state);
  if (!entry) return false;
  pendingStates.delete(state);
  if (entry.expiresAt <= Date.now()) return false;

  const actualBuf = Buffer.from(sha256Hex(nonce), 'hex');
  const expectedBuf = Buffer.from(entry.nonceHashHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function buildGitHubAuthorizeUrl(state: string): string {
  const clientId = (process.env['GITHUB_CLIENT_ID'] || '').trim();
  if (!clientId) {
    throw new Error(
      'GitHub OAuth is not configured yet. Add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in Settings -> Secrets.',
    );
  }
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getRedirectUri(),
    scope: 'read:user repo',
    state,
    allow_signup: 'true',
  });
  return `${GITHUB_OAUTH_AUTHORIZE}?${params.toString()}`;
}

export async function exchangeGitHubCodeForToken(code: string): Promise<{ accessToken: string; scope: string }> {
  const clientId = (process.env['GITHUB_CLIENT_ID'] || '').trim();
  const clientSecret = (process.env['GITHUB_CLIENT_SECRET'] || '').trim();
  if (!clientId || !clientSecret) {
    throw new Error('GitHub OAuth credentials (GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET) are missing on the server.');
  }

  const res = await fetch(GITHUB_OAUTH_TOKEN, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'AI-Manager-Workstation',
    },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: getRedirectUri(),
    }),
  });

  if (!res.ok) {
    throw new Error(`GitHub token exchange failed (HTTP ${res.status}).`);
  }
  const data = (await res.json()) as {
    access_token?: string;
    scope?: string;
    error?: string;
    error_description?: string;
  };
  if (data.error || !data.access_token) {
    throw new Error(data.error_description || data.error || 'GitHub did not return an access token.');
  }
  return {
    accessToken: data.access_token,
    scope: data.scope || '',
  };
}

export function saveSessionToken(accessToken: string, scope: string, user?: GitHubUserProfile): string {
  pruneMaps();
  const sessionId = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  sessions.set(sessionId, {
    accessToken,
    scope,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
    user,
  });
  return sessionId;
}

export function getSessionEntry(sessionId?: string | null): GitHubSessionEntry | null {
  pruneMaps();
  if (!sessionId) return null;
  const entry = sessions.get(sessionId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return null;
  }
  return entry;
}

export interface WorkspaceAuthorizationFailure {
  status: 401 | 403 | 503;
  error: string;
}

/**
 * The server currently stores one shared workspace per process. Until durable
 * per-user/project isolation is available, only the configured GitHub owner may
 * access it. An unset owner fails closed.
 */
export function authorizeWorkspaceOwner(
  userLogin: unknown,
  configuredOwnerLogin = process.env['AI_MANAGER_WORKSPACE_OWNER_LOGIN'] || '',
): WorkspaceAuthorizationFailure | null {
  if (typeof userLogin !== 'string' || !userLogin.trim()) {
    return { status: 401, error: 'A valid GitHub session is required.' };
  }
  const owner = configuredOwnerLogin.trim().replace(/^@/, '').toLowerCase();
  if (!owner) {
    return {
      status: 503,
      error: 'Workspace access is disabled until AI_MANAGER_WORKSPACE_OWNER_LOGIN is configured.',
    };
  }
  if (userLogin.trim().replace(/^@/, '').toLowerCase() !== owner) {
    return { status: 403, error: 'This GitHub account is not authorized to access the shared workspace.' };
  }
  return null;
}

export function getSessionToken(sessionId?: string | null): string | null {
  return getSessionEntry(sessionId)?.accessToken ?? null;
}

export function deleteSessionToken(sessionId?: string | null): void {
  if (!sessionId) return;
  sessions.delete(sessionId);
}

export function renderOAuthCallbackHtml(payload: { type: 'GITHUB_AUTH_SUCCESS' | 'GITHUB_AUTH_ERROR'; message?: string; login?: string }): string {
  const expectedOrigin = getExpectedOrigin();
  const safePayloadJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const safeOriginJson = JSON.stringify(expectedOrigin).replace(/</g, '\\u003c');
  const statusText =
    payload.type === 'GITHUB_AUTH_SUCCESS'
      ? `GitHub account connected${payload.login ? ` (@${payload.login})` : ''}. Closing window...`
      : `GitHub sign-in error: ${payload.message || 'Authentication failed.'}`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>GitHub Authorization</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 24px; }
    .card { max-width: 420px; background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 20px; text-align: center; }
    h1 { font-size: 16px; margin: 0 0 8px; }
    p { font-size: 13px; color: #94a3b8; margin: 0 0 16px; line-height: 1.5; }
    button { background: #06b6d4; color: #0f172a; border: 0; border-radius: 6px; padding: 8px 14px; font-weight: 600; cursor: pointer; font-size: 13px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>AI Manager — GitHub Connection</h1>
    <p id="status"></p>
    <button type="button" onclick="window.close()">Close Window</button>
  </div>
  <script>
    (function () {
      var payload = ${safePayloadJson};
      var targetOrigin = ${safeOriginJson};
      document.getElementById('status').textContent = ${JSON.stringify(statusText).replace(/</g, '\\u003c')};
      if (window.opener && !window.opener.closed) {
        try {
          window.opener.postMessage(payload, targetOrigin);
        } catch (e) {}
        try {
          if (window.location.origin !== targetOrigin) {
            window.opener.postMessage(payload, window.location.origin);
          }
        } catch (e) {}
        setTimeout(function () { window.close(); }, 350);
      }
    })();
  </script>
</body>
</html>`;
}

// ============================================================================
// STRICT REPO IDENTIFIER VALIDATION (NO SSRF / PATH INJECTION)
// ============================================================================
const SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/;

export function parseGitHubRepoRef(raw: string): { owner: string; repo: string; fullName: string } {
  let cleaned = raw.trim();
  if (!cleaned) {
    throw new Error('Repository name is required (format: owner/repo or https://github.com/owner/repo).');
  }

  // Strip full GitHub URL prefix if provided
  cleaned = cleaned
    .replace(/^https?:\/\/(www\.)?github\.com\//i, '')
    .replace(/^github\.com\//i, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/i, '');

  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length < 2) {
    throw new Error(`Invalid GitHub repository "${raw}". Use "owner/repo" (for example, "facebook/react").`);
  }
  const owner = parts[0];
  const repo = parts[1];
  if (!SEGMENT_RE.test(owner) || !SEGMENT_RE.test(repo) || owner.includes('..') || repo.includes('..')) {
    throw new Error(`Invalid GitHub repository characters in "${owner}/${repo}".`);
  }
  return { owner, repo, fullName: `${owner}/${repo}` };
}

function sanitizeGitSubPath(rawPath = ''): string {
  const cleaned = rawPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return '';
  const parts = cleaned.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.includes('\0')) {
      throw new Error(`Invalid repository path: "${rawPath}".`);
    }
  }
  return parts.join('/');
}

function sanitizeGitRef(ref?: string): string | undefined {
  if (!ref?.trim()) return undefined;
  const cleaned = ref.trim();
  if (!/^[a-zA-Z0-9._/-]{1,120}$/.test(cleaned) || cleaned.includes('..')) {
    throw new Error(`Invalid Git branch or ref: "${ref}".`);
  }
  return cleaned;
}

async function githubApiFetch<T>(apiPath: string, accessToken?: string | null): Promise<T> {
  if (!apiPath.startsWith('/')) {
    throw new Error('GitHub API path must be relative to api.github.com');
  }
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'AI-Manager-Workstation',
  };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }
  const res = await fetch(`${GITHUB_API_BASE}${apiPath}`, { headers });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { message?: string };
    const remaining = res.headers.get('x-ratelimit-remaining');
    if (res.status === 403 && remaining === '0') {
      throw new Error(
        'GitHub API rate limit reached for unauthenticated requests. Connect your GitHub account to raise the rate limit.',
      );
    }
    throw new Error(errBody.message || `GitHub API error (HTTP ${res.status})`);
  }
  return (await res.json()) as T;
}

function mapRepoSummary(raw: Record<string, unknown>): GitHubRepoSummary {
  const ownerObj = (raw.owner ?? {}) as { login?: string };
  return {
    fullName: String(raw.full_name || ''),
    name: String(raw.name || ''),
    owner: String(ownerObj.login || ''),
    description: typeof raw.description === 'string' ? raw.description : null,
    private: Boolean(raw.private),
    htmlUrl: String(raw.html_url || ''),
    defaultBranch: String(raw.default_branch || 'main'),
    language: typeof raw.language === 'string' ? raw.language : null,
    stars: Number(raw.stargazers_count || 0),
    forks: Number(raw.forks_count || 0),
    updatedAt: String(raw.updated_at || raw.pushed_at || ''),
    topics: Array.isArray(raw.topics) ? raw.topics.map(String).slice(0, 10) : [],
  };
}

export async function getGitHubUserProfile(accessToken: string): Promise<GitHubUserProfile> {
  const raw = await githubApiFetch<Record<string, unknown>>('/user', accessToken);
  return {
    login: String(raw.login || ''),
    name: typeof raw.name === 'string' ? raw.name : null,
    avatarUrl: String(raw.avatar_url || ''),
    htmlUrl: String(raw.html_url || ''),
    publicRepos: Number(raw.public_repos || 0),
    privateRepos: Number(raw.total_private_repos || 0),
  };
}

export async function listUserGitHubRepos(accessToken: string, limit = 40): Promise<GitHubRepoSummary[]> {
  const perPage = Math.max(1, Math.min(100, limit));
  const rawList = await githubApiFetch<Record<string, unknown>[]>(
    `/user/repos?sort=updated&per_page=${perPage}&affiliation=owner,collaborator,organization_member`,
    accessToken,
  );
  return rawList.map(mapRepoSummary);
}

export async function searchPublicGitHubRepos(
  query: string,
  accessToken?: string | null,
  limit = 15,
): Promise<{ totalCount: number; repos: GitHubRepoSummary[] }> {
  const trimmed = query.trim();
  if (!trimmed) {
    throw new Error('Enter a repository name or search query (e.g. "tailwindcss", "facebook/react").');
  }
  const perPage = Math.max(1, Math.min(30, limit));
  const data = await githubApiFetch<{ total_count?: number; items?: Record<string, unknown>[] }>(
    `/search/repositories?q=${encodeURIComponent(trimmed)}&sort=stars&order=desc&per_page=${perPage}`,
    accessToken,
  );
  return {
    totalCount: Number(data.total_count || 0),
    repos: (data.items || []).map(mapRepoSummary),
  };
}

export async function inspectGitHubRepo(
  repoRef: string,
  opts?: { dirPath?: string; ref?: string; accessToken?: string | null },
): Promise<{
  repo: GitHubRepoSummary;
  dirPath: string;
  ref: string;
  entries: GitHubRepoContentItem[];
  readmeSnippet: string | null;
}> {
  const { owner, repo } = parseGitHubRepoRef(repoRef);
  const cleanDir = sanitizeGitSubPath(opts?.dirPath || '');
  const cleanRef = sanitizeGitRef(opts?.ref);

  const repoRaw = await githubApiFetch<Record<string, unknown>>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    opts?.accessToken,
  );
  const summary = mapRepoSummary(repoRaw);
  const effectiveRef = cleanRef || summary.defaultBranch || 'main';

  const contentsPath = cleanDir
    ? `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${cleanDir
        .split('/')
        .map(encodeURIComponent)
        .join('/')}?ref=${encodeURIComponent(effectiveRef)}`
    : `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents?ref=${encodeURIComponent(effectiveRef)}`;

  const contentsRaw = await githubApiFetch<Record<string, unknown> | Record<string, unknown>[]>(
    contentsPath,
    opts?.accessToken,
  );
  const list = Array.isArray(contentsRaw) ? contentsRaw : [contentsRaw];
  const entries: GitHubRepoContentItem[] = list
    .map((item) => ({
      name: String(item.name || ''),
      path: String(item.path || ''),
      type: (item.type === 'dir' ? 'dir' : item.type === 'symlink' ? 'symlink' : item.type === 'submodule' ? 'submodule' : 'file') as GitHubRepoContentItem['type'],
      size: Number(item.size || 0),
      htmlUrl: typeof item.html_url === 'string' ? item.html_url : null,
    }))
    .sort((a, b) => {
      if (a.type === 'dir' && b.type !== 'dir') return -1;
      if (a.type !== 'dir' && b.type === 'dir') return 1;
      return a.name.localeCompare(b.name);
    });

  let readmeSnippet: string | null = null;
  if (!cleanDir) {
    try {
      const readmeRaw = await githubApiFetch<{ content?: string; encoding?: string }>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/readme?ref=${encodeURIComponent(effectiveRef)}`,
        opts?.accessToken,
      );
      if (readmeRaw.content && readmeRaw.encoding === 'base64') {
        readmeSnippet = Buffer.from(readmeRaw.content.replace(/\n/g, ''), 'base64').toString('utf8').slice(0, 6_000);
      }
    } catch {
      readmeSnippet = null;
    }
  }

  return {
    repo: summary,
    dirPath: cleanDir,
    ref: effectiveRef,
    entries,
    readmeSnippet,
  };
}

export async function readGitHubRepoFile(
  repoRef: string,
  filePath: string,
  opts?: { ref?: string; accessToken?: string | null },
): Promise<{
  fullName: string;
  path: string;
  ref: string;
  size: number;
  content: string;
  truncated: boolean;
}> {
  const { owner, repo, fullName } = parseGitHubRepoRef(repoRef);
  const cleanFile = sanitizeGitSubPath(filePath);
  if (!cleanFile) {
    throw new Error('A file path inside the repository is required.');
  }
  const cleanRef = sanitizeGitRef(opts?.ref);
  const refQuery = cleanRef ? `?ref=${encodeURIComponent(cleanRef)}` : '';
  const data = await githubApiFetch<{
    type?: string;
    size?: number;
    content?: string;
    encoding?: string;
    path?: string;
  }>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${cleanFile
      .split('/')
      .map(encodeURIComponent)
      .join('/')}${refQuery}`,
    opts?.accessToken,
  );

  if (data.type && data.type !== 'file') {
    throw new Error(`"${cleanFile}" is a ${data.type}, not a readable file.`);
  }
  if (!data.content || data.encoding !== 'base64') {
    throw new Error(`File "${cleanFile}" is too large (>1 MB) or unavailable via GitHub Contents API.`);
  }
  const decoded = Buffer.from(data.content.replace(/\n/g, ''), 'base64').toString('utf8');
  const maxChars = 120_000;
  return {
    fullName,
    path: data.path || cleanFile,
    ref: cleanRef || 'default',
    size: Number(data.size || decoded.length),
    content: decoded.slice(0, maxChars),
    truncated: decoded.length > maxChars,
  };
}

const IMPORTABLE_TEXT_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.md', '.txt', '.html', '.htm', '.css', '.scss',
  '.py', '.kt', '.kts', '.java', '.xml', '.gradle', '.yml', '.yaml', '.toml', '.ini', '.sh', '.sql',
  '.c', '.cpp', '.h', '.hpp', '.rs', '.go', '.dart', '.rb', '.php', '.swift', '.cs', '.smali', '.pro',
  '.env.example', '.gitignore', '.dockerfile',
]);

function isImportableRepoFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (lower.startsWith('.git/') || lower.includes('/.git/') || lower.includes('node_modules/')) return false;
  const base = path.posix.basename(lower);
  if (base === 'dockerfile' || base === 'makefile' || base === 'license' || base === 'readme') return true;
  const ext = path.posix.extname(lower);
  return IMPORTABLE_TEXT_EXTS.has(ext);
}

export async function importGitHubRepoToWorkspace(
  repoRef: string,
  opts?: { ref?: string; accessToken?: string | null },
): Promise<{
  fullName: string;
  branch: string;
  targetDir: string;
  importedFiles: string[];
  skippedFiles: number;
  totalBytes: number;
}> {
  const { owner, repo, fullName } = parseGitHubRepoRef(repoRef);
  const cleanRef = sanitizeGitRef(opts?.ref);

  const repoRaw = await githubApiFetch<Record<string, unknown>>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    opts?.accessToken,
  );
  const summary = mapRepoSummary(repoRaw);
  const branch = cleanRef || summary.defaultBranch || 'main';

  const treeData = await githubApiFetch<{
    tree?: { path?: string; type?: string; size?: number; sha?: string }[];
  }>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    opts?.accessToken,
  );

  const safeFolderSlug = `${owner}_${repo}`.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  const targetDir = `projects/git_${safeFolderSlug}`;
  const blobs = (treeData.tree || []).filter((node) => node.type === 'blob' && typeof node.path === 'string');

  const importedFiles: string[] = [];
  let skippedFiles = 0;
  let totalBytes = 0;

  for (const node of blobs) {
    if (importedFiles.length >= MAX_IMPORT_FILES || totalBytes >= MAX_IMPORT_TOTAL_BYTES) {
      skippedFiles++;
      continue;
    }
    const rawFilePath = String(node.path || '');
    const nodeSize = Number(node.size || 0);
    if (nodeSize > MAX_IMPORT_FILE_BYTES || !isImportableRepoFile(rawFilePath)) {
      skippedFiles++;
      continue;
    }
    let cleanSubPath: string;
    try {
      cleanSubPath = sanitizeGitSubPath(rawFilePath);
    } catch {
      skippedFiles++;
      continue;
    }
    try {
      const fileData = await readGitHubRepoFile(fullName, cleanSubPath, {
        ref: branch,
        accessToken: opts?.accessToken,
      });
      if (totalBytes + fileData.content.length > MAX_IMPORT_TOTAL_BYTES) {
        skippedFiles++;
        continue;
      }
      const destPath = `${targetDir}/${cleanSubPath}`;
      await writeTextFile(destPath, fileData.content);
      importedFiles.push(destPath);
      totalBytes += fileData.content.length;
    } catch {
      skippedFiles++;
    }
  }

  return {
    fullName,
    branch,
    targetDir,
    importedFiles,
    skippedFiles,
    totalBytes,
  };
}
