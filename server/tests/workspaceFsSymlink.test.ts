import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getFileProperties, resolveSafePath, searchWorkspace, WORKSPACE_ROOT } from '../services/workspaceFs.ts';

test('workspace APIs do not follow symbolic links outside the workspace', async () => {
  await fs.mkdir(WORKSPACE_ROOT, { recursive: true });
  const workspaceRoot = await fs.mkdtemp(path.join(WORKSPACE_ROOT, 'symlink-security-'));
  let externalRoot: string | undefined;

  try {
    externalRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-manager-symlink-'));
    const marker = `external-only-${process.pid}-${Date.now()}`;
    const outsideFile = path.join(externalRoot, 'secret.txt');
    const linkPath = path.join(workspaceRoot, 'outside-link');
    await fs.writeFile(outsideFile, marker, 'utf8');
    await fs.symlink(externalRoot, linkPath, 'dir');

    const relativeRoot = path.relative(WORKSPACE_ROOT, workspaceRoot).split(path.sep).join('/');
    const relativeLink = `${relativeRoot}/outside-link`;
    assert.throws(() => resolveSafePath(relativeLink), /symbolic link/i);
    assert.throws(() => resolveSafePath(`${relativeLink}/secret.txt`), /symbolic link/i);

    const properties = await getFileProperties(relativeLink);
    assert.equal(properties.isSymlink, true);
    assert.equal(properties.sha256, 'N/A (symbolic link)');
    assert.equal(properties.md5, 'N/A (symbolic link)');

    const matches = await searchWorkspace(marker, relativeRoot, true);
    assert.deepEqual(matches, []);
  } finally {
    await fs.rm(workspaceRoot, { recursive: true, force: true });
    if (externalRoot) await fs.rm(externalRoot, { recursive: true, force: true });
  }
});