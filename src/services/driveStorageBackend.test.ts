import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDriveVaultManifest,
  parseDriveVaultManifest,
} from './driveStorageBackend.ts';

test('buildDriveVaultManifest and parseDriveVaultManifest roundtrip workspace files, APKs, bookmarks and chats', () => {
  const manifest = buildDriveVaultManifest({
    sourceAccountHint: 'dev@example.com',
    backedUpAt: '2026-12-11T04:00:00.000Z',
    workspaceFiles: [
      {
        id: 'f1',
        path: 'projects/app/main.ts',
        name: 'main.ts',
        isDirectory: false,
        isBinary: false,
        size: 120,
        content: 'console.log("hello");',
        encoding: 'utf8',
        updatedAt: '2026-12-11T04:00:00.000Z',
      },
    ],
    apks: [
      {
        path: 'apks/sample.apk',
        fileName: 'sample.apk',
        fileSize: 204800,
        sha256: 'abc123',
        packageName: 'com.example.sample',
        versionName: '1.0',
        versionCode: '1',
        appLabel: 'Sample',
        driveFileId: 'drive_file_42',
        summary: null,
        updatedAt: '2026-12-11T04:00:00.000Z',
      },
    ],
    bookmarks: [
      {
        id: 'bm1',
        label: 'APKs',
        path: 'apks',
        kind: 'folder',
        createdAt: '2026-12-11T04:00:00.000Z',
      },
    ],
    chatMessages: [
      {
        id: 'm1',
        role: 'user',
        content: 'Reverse engineer sample.apk',
        timestamp: '2026-12-11T04:00:00.000Z',
      },
    ],
  });

  const parsed = parseDriveVaultManifest(JSON.parse(JSON.stringify(manifest)));
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.sourceAccountHint, 'dev@example.com');
  assert.equal(parsed.workspaceFiles.length, 1);
  assert.equal(parsed.apks.length, 1);
  assert.equal(parsed.apks[0].driveFileId, 'drive_file_42');
  assert.equal(parsed.bookmarks.length, 1);
  assert.equal(parsed.chatMessages.length, 1);
});

test('parseDriveVaultManifest rejects corrupted or invalid manifests', () => {
  assert.throws(() => parseDriveVaultManifest(null));
  assert.throws(() => parseDriveVaultManifest({}));
  assert.throws(() => parseDriveVaultManifest({ schemaVersion: 0 }));
});
