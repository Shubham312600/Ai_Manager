import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { zipSync, type Zippable } from 'fflate';
import {
  APKS_DIR,
  CHECKPOINTS_DIR,
  RECYCLE_BIN_DIR,
  WORKING_COPIES_DIR,
  copyOrMoveEntry,
  createCheckpoint,
  createEntry,
  deleteToRecycleBin,
  ensureWorkspaceInitialized,
  listDirectory,
  purgeRecycleBin,
  readHexSlice,
  readTextFile,
  renameEntry,
  resolveSafePath,
  restoreFromRecycleBin,
  rollbackCheckpoint,
  toRelativeWorkspacePath,
  writeTextFile,
} from '../services/workspaceFs';
import { createZipArchive, extractArchive, inspectArchive } from '../services/archiveEngine';
import {
  analyzeApkFile,
  buildStructuredArsc,
  encodeSimpleTreeToAxml,
  listWorkspaceApks,
  readApkEntryContent,
  repackageAndSignApk,
  traceLayoutElementToCode,
} from '../services/apkEngine';
import {
  detectHostRuntimes,
  executeWorkspaceFile,
  runConfinedTerminalCommand,
} from '../services/executionEngine';

function encodeUleb128(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    bytes.push(b);
  } while (v !== 0);
  return Buffer.from(bytes);
}

function buildTempTestDex(): Buffer {
  const strings = [
    '()V',
    'Landroidx/appcompat/app/AppCompatActivity;',
    'Lorg/testpkg/MainActivity;',
    'Ljava/lang/Object;',
    'V',
    'onCreate',
    'onActionClicked',
  ];
  const typeStringIndices = [1, 2, 3, 4];
  const protos = [{ shortyIdx: 4, retTypeIdx: 3 }];
  const methods = [
    { classIdx: 1, protoIdx: 0, nameIdx: 5 },
    { classIdx: 1, protoIdx: 0, nameIdx: 6 },
  ];
  const classDefs = [{ classIdx: 1, accessFlags: 0x0001, superIdx: 0 }];

  const headerSize = 112;
  const stringIdsOff = headerSize;
  const typeIdsOff = stringIdsOff + strings.length * 4;
  const protoIdsOff = typeIdsOff + typeStringIndices.length * 4;
  const fieldIdsOff = protoIdsOff + protos.length * 12;
  const methodIdsOff = fieldIdsOff;
  const classDefsOff = methodIdsOff + methods.length * 8;
  const dataOff = classDefsOff + classDefs.length * 32;

  const chunks: Buffer[] = [];
  const offsets: number[] = [];
  let cursor = dataOff;
  for (const s of strings) {
    offsets.push(cursor);
    const utf8 = Buffer.from(s, 'utf8');
    const c = Buffer.concat([encodeUleb128(s.length), utf8, Buffer.from([0])]);
    chunks.push(c);
    cursor += c.length;
  }

  const out = Buffer.alloc(cursor);
  Buffer.from('dex\n035\0', 'ascii').copy(out, 0);
  out.writeUInt32LE(cursor, 32);
  out.writeUInt32LE(headerSize, 36);
  out.writeUInt32LE(0x12345678, 40);
  out.writeUInt32LE(strings.length, 56);
  out.writeUInt32LE(stringIdsOff, 60);
  out.writeUInt32LE(typeStringIndices.length, 64);
  out.writeUInt32LE(typeIdsOff, 68);
  out.writeUInt32LE(protos.length, 72);
  out.writeUInt32LE(protoIdsOff, 76);
  out.writeUInt32LE(0, 80);
  out.writeUInt32LE(0, 84);
  out.writeUInt32LE(methods.length, 88);
  out.writeUInt32LE(methodIdsOff, 92);
  out.writeUInt32LE(classDefs.length, 96);
  out.writeUInt32LE(classDefsOff, 100);
  out.writeUInt32LE(cursor - dataOff, 104);
  out.writeUInt32LE(dataOff, 108);

  offsets.forEach((off, i) => out.writeUInt32LE(off, stringIdsOff + i * 4));
  typeStringIndices.forEach((strIdx, i) => out.writeUInt32LE(strIdx, typeIdsOff + i * 4));
  protos.forEach((p, i) => {
    const base = protoIdsOff + i * 12;
    out.writeUInt32LE(p.shortyIdx, base);
    out.writeUInt32LE(p.retTypeIdx, base + 4);
    out.writeUInt32LE(0, base + 8);
  });
  methods.forEach((m, i) => {
    const base = methodIdsOff + i * 8;
    out.writeUInt16LE(m.classIdx, base);
    out.writeUInt16LE(m.protoIdx, base + 2);
    out.writeUInt32LE(m.nameIdx, base + 4);
  });
  classDefs.forEach((c, i) => {
    const base = classDefsOff + i * 32;
    out.writeUInt32LE(c.classIdx, base);
    out.writeUInt32LE(c.accessFlags, base + 4);
    out.writeUInt32LE(c.superIdx, base + 8);
    out.writeUInt32LE(0, base + 12);
    out.writeUInt32LE(0xffffffff, base + 16);
  });

  let pos = dataOff;
  for (const c of chunks) {
    c.copy(out, pos);
    pos += c.length;
  }

  const sha1 = crypto.createHash('sha1').update(out.subarray(32)).digest();
  sha1.copy(out, 12);
  return out;
}

async function cleanupTestArtifacts(pathsToDelete: string[]): Promise<void> {
  for (const p of pathsToDelete) {
    try {
      await fs.rm(resolveSafePath(p), { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
  await purgeRecycleBin().catch(() => {});
  // Clean temporary checkpoints & working copies created by test run
  for (const dir of [CHECKPOINTS_DIR, WORKING_COPIES_DIR, RECYCLE_BIN_DIR]) {
    try {
      const items = await fs.readdir(dir);
      for (const item of items) {
        await fs.rm(path.join(dir, item), { recursive: true, force: true });
      }
    } catch {
      // ignore
    }
  }
}

test('workspace starts cleanly empty with zero seeded dummy projects or APKs', async () => {
  await ensureWorkspaceInitialized();
  const projects = await listDirectory('projects');
  const apks = await listWorkspaceApks();
  assert.equal(projects.entries.some((e) => e.name === 'pulse-web-app' || e.name === 'script-lab'), false);
  assert.equal(apks.some((a) => a.name === 'fieldops_sample_v1.apk'), false);
});

test('workspaceFs blocks path traversal and supports CRUD + recycle bin + checkpoints', async () => {
  await ensureWorkspaceInitialized();
  assert.throws(() => resolveSafePath('../../etc/passwd'), /Path traversal blocked/);

  const projectRel = await createEntry('projects', '_unit_test_proj', 'folder');
  try {
    const testFile = await createEntry(projectRel, 'notes.txt', 'file', 'initial_v1');
    const read1 = await readTextFile(testFile);
    assert.equal(read1.content, 'initial_v1');

    const cp = await createCheckpoint(projectRel, 'Unit Test Snapshot', 'Before edit');
    await writeTextFile(testFile, 'mutated_v2');
    assert.equal((await readTextFile(testFile)).content, 'mutated_v2');

    await rollbackCheckpoint(cp.id);
    assert.equal((await readTextFile(testFile)).content, 'initial_v1');

    const del = await deleteToRecycleBin(testFile, false);
    assert.equal(del.deleted, true);
    assert.ok(del.recycleEntry?.id);
    await restoreFromRecycleBin(del.recycleEntry!.id);
    assert.equal((await readTextFile(testFile)).content, 'initial_v1');

    await deleteToRecycleBin(testFile, true);
    const listing = await listDirectory(projectRel);
    assert.equal(listing.entries.some((e) => e.name === 'notes.txt'), false);

    await assert.rejects(() => renameEntry('', 'renamed'), /workspace root/i);
    await assert.rejects(() => renameEntry(projectRel, '..'), /Invalid/i);
    await assert.rejects(
      () => copyOrMoveEntry(projectRel, projectRel, 'copy'),
      /into itself/i,
    );
  } finally {
    await cleanupTestArtifacts([projectRel]);
  }
});

test('archiveEngine creates, inspects, and safely extracts a ZIP archive', async () => {
  await ensureWorkspaceInitialized();
  const projectRel = await createEntry('projects', '_unit_zip_src', 'folder');
  try {
    await createEntry(projectRel, 'index.html', 'file', '<h1>OK</h1>');
    await createEntry(projectRel, 'style.css', 'file', 'body { margin: 0; }');
    await createEntry(projectRel, 'main.js', 'file', 'console.log("ok");');

    const created = await createZipArchive([projectRel], 'projects/_test_bundle.zip');
    assert.equal(created.fileCount, 3);
    assert.ok(created.size > 50);

    const inspection = await inspectArchive('projects/_test_bundle.zip');
    assert.equal(inspection.integrityValid, true);
    assert.equal(inspection.securityChecks.pathTraversalBlocked, 0);
    const htmlEntry = inspection.entries.find((e) => e.path.endsWith('index.html'));
    assert.ok(htmlEntry);

    const extracted = await extractArchive('projects/_test_bundle.zip', 'projects/_test_extracted');
    assert.equal(extracted.extractedFiles, 3);
  } finally {
    await cleanupTestArtifacts([projectRel, 'projects/_test_bundle.zip', 'projects/_test_extracted']);
  }
});

test('apkEngine parses binary AXML/ARSC/DEX, traces UI button to DEX method, and repackages', async () => {
  await ensureWorkspaceInitialized();
  const tempApkAbs = path.join(APKS_DIR, '_unit_fixture.apk');
  const tempApkRel = toRelativeWorkspacePath(tempApkAbs);
  let rebuiltPath: string | null = null;
  let workingCopyPath: string | null = null;

  try {
    const manifestBuf = encodeSimpleTreeToAxml({
      tag: 'manifest',
      attrs: { package: 'org.testpkg', 'android:versionCode': '1', 'android:versionName': '1.0.0' },
      children: [
        { tag: 'uses-sdk', attrs: { 'android:minSdkVersion': '26', 'android:targetSdkVersion': '35' }, children: [] },
        {
          tag: 'application',
          attrs: { 'android:label': 'TestApp' },
          children: [
            { tag: 'activity', attrs: { 'android:name': 'org.testpkg.MainActivity', 'android:exported': 'true' }, children: [] },
          ],
        },
      ],
    });
    const layoutBuf = encodeSimpleTreeToAxml({
      tag: 'LinearLayout',
      attrs: { 'android:id': '@0x7f080001', 'android:orientation': 'vertical', 'android:layout_width': 'match_parent', 'android:layout_height': 'match_parent' },
      children: [
        {
          tag: 'Button',
          attrs: { 'android:id': '@0x7f080002', 'android:text': 'Trigger Action', 'android:onClick': 'onActionClicked', 'android:layout_width': 'match_parent', 'android:layout_height': 'wrap_content' },
          children: [],
        },
      ],
    });
    const arscBuf = buildStructuredArsc(
      [
        { type: 'id', name: 'btn_action', value: 'Trigger Action' },
        { type: 'string', name: 'app_name', value: 'TestApp' },
      ],
      'org.testpkg',
    );
    const dexBuf = buildTempTestDex();
    const apkZip: Zippable = {
      'AndroidManifest.xml': new Uint8Array(manifestBuf),
      'resources.arsc': new Uint8Array(arscBuf),
      'classes.dex': new Uint8Array(dexBuf),
      'res/layout/activity_main.xml': new Uint8Array(layoutBuf),
      'assets/public/app.js': new TextEncoder().encode('export const hello = "live-code";\n'),
    };
    await fs.writeFile(tempApkAbs, zipSync(apkZip, { level: 6 }));

    const hex = await readHexSlice(tempApkRel, 0, 4);
    assert.deepEqual(hex.bytes, [0x50, 0x4b, 0x03, 0x04]);

    const report = await analyzeApkFile(tempApkRel);
    workingCopyPath = report.workingCopyPath;
    assert.equal(report.manifest.packageName, 'org.testpkg');
    assert.equal(report.manifest.sourceKind, 'decoded-axml');
    assert.equal(report.dexFiles[0].version, '035');
    assert.ok(report.dexFiles[0].classes.some((c) => c.className === 'org.testpkg.MainActivity'));

    const mainScreen = report.layouts.find((l) => l.screenName === 'activity_main');
    assert.ok(mainScreen);
    const actionBtn = mainScreen!.rootNode.children.find((c) => c.onClick === 'onActionClicked');
    assert.ok(actionBtn);

    const trace = traceLayoutElementToCode(report.id, mainScreen!.layoutFile, actionBtn!.id);
    assert.equal(trace.candidates[0]?.methodName, 'onActionClicked');
    assert.equal(trace.candidates[0]?.confidence, 'High');

    const decodedManifestEntry = await readApkEntryContent(tempApkRel, 'AndroidManifest.xml');
    assert.equal(decodedManifestEntry.decodedFromAxml, true);
    assert.ok(decodedManifestEntry.content.includes('org.testpkg'));

    const assetCodeEntry = await readApkEntryContent(tempApkRel, 'assets/public/app.js');
    assert.equal(assetCodeEntry.isBinary, false);
    assert.ok(assetCodeEntry.content.includes('live-code'));

    const editedXml = mainScreen!.rawXml.replace('Trigger Action', 'Action Updated');
    const rebuilt = await repackageAndSignApk(
      report.id,
      [{ entryPath: mainScreen!.layoutFile, content: editedXml, encoding: 'axml' }],
      'aimanager-dev-key',
      { 'string/app_name': 'TestApp Rebuilt' },
    );
    rebuiltPath = rebuilt.outputPath;
    const reanalyzed = await analyzeApkFile(rebuilt.outputPath);
    assert.ok(reanalyzed.layouts[0]?.rawXml.includes('Action Updated'));
    assert.ok(reanalyzed.resources.some((r) => r.name === 'app_name' && r.value === 'TestApp Rebuilt'));
  } finally {
    const cleanupList = [tempApkRel];
    if (rebuiltPath) cleanupList.push(rebuiltPath);
    if (workingCopyPath) cleanupList.push(workingCopyPath);
    await cleanupTestArtifacts(cleanupList);
  }
});

test('executionEngine detects Node.js, executes real JS script, and blocks shell metacharacters', async () => {
  await ensureWorkspaceInitialized();
  const projectRel = await createEntry('projects', '_unit_exec_proj', 'folder');
  try {
    const scriptRel = await createEntry(projectRel, 'run.js', 'file', 'console.log("SUM=" + (21 + 21));\n');
    const runtimes = await detectHostRuntimes();
    assert.equal(runtimes.find((r) => r.id === 'nodejs')?.available, true);

    const res = await executeWorkspaceFile(scriptRel);
    assert.equal(res.exitCode, 0);
    assert.match(res.stdout, /SUM=42/);

    await assert.rejects(() => runConfinedTerminalCommand('ls; rm -rf /'), /Shell metacharacters/);
    await assert.rejects(() => runConfinedTerminalCommand('node -e "process.exit(1)"'), /is disabled/i);
    await assert.rejects(() => runConfinedTerminalCommand('python3 -c "print(1)"'), /is disabled/i);
    await assert.rejects(() => runConfinedTerminalCommand('find . -delete'), /is disabled/i);
  } finally {
    await cleanupTestArtifacts([projectRel]);
  }
});

test('geminiAgent builds project index, detects patch conflicts before overwriting, and tracks workflow stages', async () => {
  await ensureWorkspaceInitialized();
  const projectRel = await createEntry('projects', '_unit_agent_proj', 'folder');
  try {
    await createEntry(projectRel, 'index.html', 'file', '<!doctype html><title>Test</title>');
    const tmpPath = await createEntry(projectRel, 'conflict.txt', 'file', 'line1\n');

    const {
      buildProjectIndex,
      createStagedPatch,
      deriveWorkflowStages,
      formatGeminiApiError,
      resolveStagedPatch,
    } = await import('../services/geminiAgent');

    const idx = await buildProjectIndex(projectRel, true);
    assert.equal(idx.totalFiles, 2);
    assert.ok(idx.languages.some((l) => l.language === 'HTML'));
    assert.ok(idx.entryPoints.some((p) => p.endsWith('index.html')));

    const patch = await createStagedPatch({
      filePath: tmpPath,
      title: 'Test patch',
      explanation: 'Update line1',
      modifiedContent: 'line1_patched\n',
      source: 'gemini-agent',
    });
    await writeTextFile(tmpPath, 'user_edited_concurrently\n');
    await assert.rejects(() => resolveStagedPatch(patch.id, 'apply', false), /Conflict detected/);

    const applied = await resolveStagedPatch(patch.id, 'apply', true);
    assert.equal(applied.patch.status, 'applied');
    assert.ok(applied.checkpointId);
    assert.equal((await readTextFile(tmpPath)).content, 'line1_patched\n');

    const stages = deriveWorkflowStages(
      [
        { id: '1', toolName: 'build_project_index', args: {}, status: 'ok', summary: 'Indexed', durationMs: 5 },
        { id: '2', toolName: 'run_code', args: {}, status: 'ok', summary: 'Ran node (exit 1, 10ms)', durationMs: 10 },
        { id: '3', toolName: 'propose_patch', args: {}, status: 'ok', summary: 'Staged patch', durationMs: 2 },
        { id: '4', toolName: 'run_code', args: {}, status: 'ok', summary: 'Ran node (exit 0, 10ms)', durationMs: 10 },
      ],
      ['patch_1'],
    );
    assert.deepEqual(stages, ['Understand', 'Inspect', 'Plan', 'Implement', 'Review', 'Test', 'Repair', 'Verify', 'Report']);
    assert.match(formatGeminiApiError(new Error('403 PERMISSION_DENIED'), 'gemini-4-hydrogen'), /Settings > Secrets/);
  } finally {
    await cleanupTestArtifacts([projectRel]);
  }
});
