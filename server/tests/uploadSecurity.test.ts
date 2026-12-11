import assert from 'node:assert/strict';
import test from 'node:test';
import { UploadQuota, UploadRateLimiter } from '../services/uploadSecurity.ts';

test('upload quota caps concurrent reservations and aggregate temporary bytes', () => {
  const quota = new UploadQuota({
    maxActiveUploadsPerOwner: 2,
    maxActiveUploadsTotal: 3,
    maxBytesPerOwner: 10,
    maxBytesTotal: 12,
  });

  assert.equal(quota.reserve('OwnerA', 'first', 6), true);
  assert.equal(quota.reserve('ownera', 'second', 4), true);
  assert.equal(quota.reserve('OwnerA', 'third', 0), false);
  assert.equal(quota.reserve('OwnerB', 'fourth', 3), false);
  assert.deepEqual(quota.getUsage('OWNERa'), { activeUploads: 2, reservedBytes: 10 });

  assert.equal(quota.release('OwnerA', 'first'), true);
  assert.equal(quota.reserve('OwnerB', 'fourth', 3), true);
  assert.deepEqual(quota.getUsage('ownerb'), { activeUploads: 1, reservedBytes: 3 });
});

test('upload reservations can shrink to actual bytes and release cleanly', () => {
  const quota = new UploadQuota({
    maxActiveUploadsPerOwner: 2,
    maxActiveUploadsTotal: 2,
    maxBytesPerOwner: 10,
    maxBytesTotal: 10,
  });

  assert.equal(quota.reserve('owner', 'multipart', 10), true);
  assert.equal(quota.resize('owner', 'multipart', 4), true);
  assert.equal(quota.reserve('owner', 'chunked', 6), true);
  assert.equal(quota.resize('owner', 'chunked', 7), false);
  assert.deepEqual(quota.getUsage('owner'), { activeUploads: 2, reservedBytes: 10 });
  assert.equal(quota.release('owner', 'multipart'), true);
  assert.equal(quota.release('owner', 'multipart'), false);
  assert.deepEqual(quota.getUsage('owner'), { activeUploads: 1, reservedBytes: 6 });
});

test('upload rate limiter allows the configured window then reports retry time', () => {
  const limiter = new UploadRateLimiter();

  assert.deepEqual(limiter.consume('owner:chunk', 2, 1_000, 100), {
    allowed: true,
    retryAfterMs: 0,
  });
  assert.deepEqual(limiter.consume('owner:chunk', 2, 1_000, 200), {
    allowed: true,
    retryAfterMs: 0,
  });
  assert.deepEqual(limiter.consume('owner:chunk', 2, 1_000, 300), {
    allowed: false,
    retryAfterMs: 800,
  });
  assert.equal(limiter.consume('other:chunk', 2, 1_000, 300).allowed, true);
  assert.equal(limiter.consume('owner:chunk', 2, 1_000, 1_100).allowed, true);
});

test('upload rate limiter reclaims expired keys when its tracking capacity is full', () => {
  const limiter = new UploadRateLimiter(1);

  assert.equal(limiter.consume('owner:first', 1, 100, 0).allowed, true);
  assert.deepEqual(limiter.consume('owner:second', 1, 100, 50), {
    allowed: false,
    retryAfterMs: 100,
  });
  assert.deepEqual(limiter.consume('owner:second', 1, 100, 100), {
    allowed: true,
    retryAfterMs: 0,
  });
});
