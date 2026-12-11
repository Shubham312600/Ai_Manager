import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiBackendUnavailableError,
  ApiHttpError,
  isBackendUnavailableError,
  isRemoteNotFoundError,
  isValidOverviewPayload,
  mergeRemoteAndLocalApks,
  mergeRemoteAndLocalFiles,
  parseApiJsonResponse,
} from './api';

test('parseApiJsonResponse rejects Capacitor HTML fallback responses with ApiBackendUnavailableError', async () => {
  const htmlResponse = new Response('<!doctype html><html><body><div id="root"></div></body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });

  await assert.rejects(
    () => parseApiJsonResponse(htmlResponse),
    (err: unknown) => err instanceof ApiBackendUnavailableError && isBackendUnavailableError(err),
  );
});

test('parseApiJsonResponse preserves HTTP auth denials instead of treating them as backend outages', async () => {
  for (const status of [401, 403]) {
    const response = new Response('<!doctype html><html><body>Access denied</body></html>', {
      status,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });

    await assert.rejects(
      () => parseApiJsonResponse(response),
      (err: unknown) => {
        assert.ok(err instanceof ApiHttpError);
        assert.equal(err.status, status);
        assert.equal(isBackendUnavailableError(err), false);
        return true;
      },
    );
  }

  const misleadingMessage = new Response(JSON.stringify({ error: 'Backend server unavailable' }), {
    status: 403,
    headers: { 'content-type': 'application/json' },
  });
  await assert.rejects(
    () => parseApiJsonResponse(misleadingMessage),
    (err: unknown) => err instanceof ApiHttpError && !isBackendUnavailableError(err),
  );
});

test('parseApiJsonResponse rejects empty 200 responses instead of returning empty objects', async () => {
  const emptyResponse = new Response('', {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

  await assert.rejects(
    () => parseApiJsonResponse(emptyResponse),
    (err: unknown) => err instanceof ApiBackendUnavailableError,
  );
});

test('parseApiJsonResponse parses valid JSON and surfaces server error messages', async () => {
  const okResponse = new Response(JSON.stringify({ ok: true, count: 3 }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  const data = await parseApiJsonResponse<{ ok: boolean; count: number }>(okResponse);
  assert.deepEqual(data, { ok: true, count: 3 });

  const errResponse = new Response(JSON.stringify({ error: 'Invalid path' }), {
    status: 400,
    headers: { 'content-type': 'application/json' },
  });
  await assert.rejects(() => parseApiJsonResponse(errResponse), /Invalid path/);
});

test('isValidOverviewPayload rejects partial or empty objects and accepts valid overview payloads', () => {
  assert.equal(isValidOverviewPayload({}), false);
  assert.equal(isValidOverviewPayload({ stats: {} }), false);
  assert.equal(isValidOverviewPayload(null), false);
  assert.equal(
    isValidOverviewPayload({
      stats: { projectCount: 2, projects: [] },
    }),
    true,
  );
});

test('mergeRemoteAndLocalApks preserves locally uploaded APKs after connecting a remote backend', () => {
  const local = [
    { path: 'apks/offline_app.apk', name: 'offline_app.apk', size: 12_000_000, modifiedAt: '2026-12-11T10:00:00.000Z' },
    { path: 'apks/shared.apk', name: 'shared.apk', size: 5_000_000, modifiedAt: '2026-12-11T09:00:00.000Z' },
  ];
  const remote = [
    { path: 'apks/shared.apk', name: 'shared.apk', size: 5_000_000, modifiedAt: '2026-12-11T11:00:00.000Z' },
  ];
  const merged = mergeRemoteAndLocalApks(remote, local);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].path, 'apks/shared.apk');
  assert.equal(merged[1].path, 'apks/offline_app.apk');
});

test('mergeRemoteAndLocalFiles keeps locally uploaded files visible alongside remote directory listings', () => {
  const merged = mergeRemoteAndLocalFiles(
    [],
    [
      {
        name: 'offline_app.apk',
        path: 'apks/offline_app.apk',
        isDirectory: false,
        isSymlink: false,
        size: 12_000_000,
        modifiedAt: '2026-12-11T10:00:00.000Z',
        extension: '.apk',
        mimeCategory: 'apk',
        permissions: '-rw-r--r--',
        isHidden: false,
      },
    ],
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].name, 'offline_app.apk');
  assert.equal(isRemoteNotFoundError(new Error('APK not found: apks/offline_app.apk')), true);
  assert.equal(isRemoteNotFoundError(new Error('Request failed (404)')), true);
  assert.equal(isRemoteNotFoundError(new Error('Permission denied')), false);
});
