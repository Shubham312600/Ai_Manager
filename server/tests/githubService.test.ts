import assert from 'node:assert/strict';
import test from 'node:test';
import {
  consumeOAuthState,
  createOAuthState,
  deleteSessionToken,
  getExpectedOrigin,
  getSessionToken,
  isAllowedRequestOrigin,
  parseGitHubRepoRef,
  renderOAuthCallbackHtml,
  saveSessionToken,
} from '../services/githubService.ts';

test('parseGitHubRepoRef accepts valid owner/repo and GitHub URL formats', () => {
  assert.deepEqual(parseGitHubRepoRef('skylot/jadx'), {
    owner: 'skylot',
    repo: 'jadx',
    fullName: 'skylot/jadx',
  });
  assert.deepEqual(parseGitHubRepoRef('https://github.com/facebook/react.git'), {
    owner: 'facebook',
    repo: 'react',
    fullName: 'facebook/react',
  });
  assert.deepEqual(parseGitHubRepoRef('github.com/vitejs/vite/'), {
    owner: 'vitejs',
    repo: 'vite',
    fullName: 'vitejs/vite',
  });
});

test('parseGitHubRepoRef rejects traversal, SSRF URLs, and malformed inputs', () => {
  assert.throws(() => parseGitHubRepoRef(''));
  assert.throws(() => parseGitHubRepoRef('onlyoneword'));
  assert.throws(() => parseGitHubRepoRef('../etc/passwd'));
  assert.throws(() => parseGitHubRepoRef('https://evil.example.com/owner/repo'));
  assert.throws(() => parseGitHubRepoRef('owner/repo?foo=bar'));
});

test('createOAuthState and consumeOAuthState enforce nonce matching and single-use replay protection', () => {
  const { state, nonce } = createOAuthState();
  assert.equal(consumeOAuthState(state, 'wrong-nonce'), false);
  // Once attempted, single-use state is consumed
  assert.equal(consumeOAuthState(state, nonce), false);

  const pair2 = createOAuthState();
  assert.equal(consumeOAuthState(pair2.state, pair2.nonce), true);
  // Replay must fail
  assert.equal(consumeOAuthState(pair2.state, pair2.nonce), false);
});

test('session token store saves, retrieves, and deletes tokens cleanly', () => {
  const sessionId = saveSessionToken('gho_test_token_123', 'read:user repo');
  assert.equal(getSessionToken(sessionId), 'gho_test_token_123');
  deleteSessionToken(sessionId);
  assert.equal(getSessionToken(sessionId), null);
});

test('isAllowedRequestOrigin rejects foreign origins and allows expected origin', () => {
  assert.equal(isAllowedRequestOrigin('https://evil.example.com'), false);
  assert.equal(isAllowedRequestOrigin(''), false);
  assert.equal(isAllowedRequestOrigin(getExpectedOrigin()), true);
});

test('renderOAuthCallbackHtml escapes script tags in error messages safely', () => {
  const html = renderOAuthCallbackHtml({
    type: 'GITHUB_AUTH_ERROR',
    message: '</script><script>alert(1)</script>',
  });
  assert.ok(!html.includes('</script><script>alert(1)'));
  assert.ok(html.includes('\\u003c/script>'));
});

test('workspace authorization requires an authenticated session', async () => {
  const { authorizeWorkspaceOwner } = await import('../services/githubService.ts');
  assert.equal(authorizeWorkspaceOwner(null, 'owner')?.status, 401);
});

test('workspace authorization fails closed when no owner is configured', async () => {
  const { authorizeWorkspaceOwner } = await import('../services/githubService.ts');
  assert.equal(authorizeWorkspaceOwner('owner', ' ')?.status, 503);
});

test('workspace authorization allows only the configured GitHub owner, case-insensitively', async () => {
  const { authorizeWorkspaceOwner } = await import('../services/githubService.ts');
  assert.equal(authorizeWorkspaceOwner('Owner', '@owner'), null);
  assert.equal(authorizeWorkspaceOwner('another-user', 'owner')?.status, 403);
});
