import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiBackendUnavailableError,
  isBackendUnavailableError,
  isValidOverviewPayload,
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
