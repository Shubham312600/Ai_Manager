import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { zipSync } from 'fflate';
import { createZipArchive, extractArchive, inspectArchive } from '../services/archiveEngine.ts';
import { ensureWorkspaceInitialized, toRelativeWorkspacePath, WORKSPACE_ROOT } from '../services/workspaceFs.ts';

test('archive inspection and extraction reject unsafe ZIP entry paths', async () => {
  await ensureWorkspaceInitialized();
  const workspaceRoot = await fs.mkdtemp(path.join(WORKSPACE_ROOT, 'archive-path-security-'));

  try {
    const relativeRoot = toRelativeWorkspacePath(workspaceRoot);
    const archivePath = `${relativeRoot}/unsafe.zip`;
    const destinationPath = `${relativeRoot}/extracted`;
    const zip = zipSync({
      '../escaped.txt': new TextEncoder().encode('must not escape'),
      'nested\\..\\windows-escaped.txt': new TextEncoder().encode('must not escape'),
      'safe.txt': new TextEncoder().encode('safe content'),
    });
    await fs.writeFile(path.join(workspaceRoot, 'unsafe.zip'), zip);

    const inspection = await inspectArchive(archivePath);
    assert.equal(inspection.securityChecks.pathTraversalBlocked, 2);
    assert.equal(inspection.integrityValid, false);

    const extracted = await extractArchive(archivePath, destinationPath);
    assert.equal(extracted.skippedUnsafe, 2);
    assert.equal(await fs.readFile(path.join(workspaceRoot, 'extracted', 'safe.txt'), 'utf8'), 'safe content');
    await assert.rejects(fs.access(path.join(workspaceRoot, 'escaped.txt')));
    await assert.rejects(fs.access(path.join(workspaceRoot, 'windows-escaped.txt')));
  } finally {
    await fs.rm(workspaceRoot, { recursive: true, force: true });
  }
});

test('archive creation refuses to follow symbolic links', async () => {
  await ensureWorkspaceInitialized();
  const workspaceRoot = await fs.mkdtemp(path.join(WORKSPACE_ROOT, 'archive-symlink-security-'));
  let externalRoot: string | undefined;

  try {
    externalRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-manager-archive-external-'));
    const relativeRoot = toRelativeWorkspacePath(workspaceRoot);
    const sourceDir = path.join(workspaceRoot, 'source');
    await fs.mkdir(sourceDir);
    await fs.writeFile(path.join(externalRoot, 'secret.txt'), 'external secret', 'utf8');
    await fs.symlink(path.join(externalRoot, 'secret.txt'), path.join(sourceDir, 'linked-secret.txt'));

    await assert.rejects(
      createZipArchive([`${relativeRoot}/source`], `${relativeRoot}/bundle.zip`),
      /symbolic link/i,
    );
    await assert.rejects(fs.access(path.join(workspaceRoot, 'bundle.zip')));
  } finally {
    await fs.rm(workspaceRoot, { recursive: true, force: true });
    if (externalRoot) await fs.rm(externalRoot, { recursive: true, force: true });
  }
});

test('archive inspection rejects declared ZIP expansion beyond its byte limit before inflating', async () => {
  await ensureWorkspaceInitialized();
  const workspaceRoot = await fs.mkdtemp(path.join(WORKSPACE_ROOT, 'archive-bomb-security-'));

  try {
    const archivePath = path.join(workspaceRoot, 'declared-large.zip');
    const bytes = new Uint8Array(zipSync({ 'small.bin': Uint8Array.of(0x41) }));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const oversized = 50 * 1024 * 1024 + 1;
    let localHeaderFound = false;
    let centralHeaderFound = false;

    for (let offset = 0; offset + 30 <= bytes.byteLength; offset += 1) {
      const signature = view.getUint32(offset, true);
      if (signature === 0x04034b50) {
        view.setUint32(offset + 22, oversized, true);
        localHeaderFound = true;
      } else if (offset + 46 <= bytes.byteLength && signature === 0x02014b50) {
        view.setUint32(offset + 24, oversized, true);
        centralHeaderFound = true;
      }
    }
    assert.equal(localHeaderFound, true);
    assert.equal(centralHeaderFound, true);
    await fs.writeFile(archivePath, bytes);

    await assert.rejects(
      inspectArchive(toRelativeWorkspacePath(archivePath)),
      /50 MB safety limit/i,
    );
  } finally {
    await fs.rm(workspaceRoot, { recursive: true, force: true });
  }
});


test('archive extraction refuses to write through destination symbolic links', async () => {
  await ensureWorkspaceInitialized();
  const workspaceRoot = await fs.mkdtemp(path.join(WORKSPACE_ROOT, 'archive-destination-symlink-security-'));
  let externalRoot: string | undefined;

  try {
    externalRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-manager-archive-destination-'));
    const relativeRoot = toRelativeWorkspacePath(workspaceRoot);
    const destination = path.join(workspaceRoot, 'destination');
    await fs.mkdir(destination);
    await fs.symlink(externalRoot, path.join(destination, 'linked'), 'dir');
    await fs.writeFile(
      path.join(workspaceRoot, 'payload.zip'),
      zipSync({ 'linked/escaped.txt': new TextEncoder().encode('must not escape') }),
    );

    await assert.rejects(
      extractArchive(`${relativeRoot}/payload.zip`, `${relativeRoot}/destination`),
      /symbolic link traversal/i,
    );
    await assert.rejects(fs.access(path.join(externalRoot, 'escaped.txt')));
  } finally {
    await fs.rm(workspaceRoot, { recursive: true, force: true });
    if (externalRoot) await fs.rm(externalRoot, { recursive: true, force: true });
  }
});
