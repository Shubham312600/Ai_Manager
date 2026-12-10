import test from 'node:test';
import assert from 'node:assert/strict';
import {
  copyOrMoveEntry,
  createCheckpoint,
  createEntry,
  deleteToRecycleBin,
  ensureWorkspaceInitialized,
  listDirectory,
  readHexSlice,
  readTextFile,
  renameEntry,
  resolveSafePath,
  restoreFromRecycleBin,
  rollbackCheckpoint,
  writeTextFile,
} from '../services/workspaceFs';
import { createZipArchive, extractArchive, inspectArchive } from '../services/archiveEngine';
import {
  analyzeApkFile,
  ensureSampleApkExists,
  repackageAndSignApk,
  traceLayoutElementToCode,
} from '../services/apkEngine';
import {
  detectHostRuntimes,
  executeWorkspaceFile,
  runConfinedTerminalCommand,
} from '../services/executionEngine';

test('workspaceFs blocks path traversal and supports CRUD + recycle bin + checkpoints', async () => {
  await ensureWorkspaceInitialized();
  assert.throws(() => resolveSafePath('../../etc/passwd'), /Path traversal blocked/);

  const testFile = await createEntry('projects/script-lab', '_unit_test_tmp.txt', 'file', 'initial_v1');
  const read1 = await readTextFile(testFile);
  assert.equal(read1.content, 'initial_v1');

  const cp = await createCheckpoint('projects/script-lab', 'Unit Test Snapshot', 'Before edit');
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
  const listing = await listDirectory('projects/script-lab');
  assert.equal(listing.entries.some((e) => e.name === '_unit_test_tmp.txt'), false);

  await assert.rejects(() => renameEntry('', 'renamed'), /workspace root/i);
  await assert.rejects(() => renameEntry('projects/script-lab', '..'), /Invalid/i);
  await assert.rejects(
    () => copyOrMoveEntry('projects/script-lab', 'projects/script-lab', 'copy'),
    /into itself/i,
  );
});

test('archiveEngine creates, inspects, and safely extracts a ZIP archive', async () => {
  await ensureWorkspaceInitialized();
  const created = await createZipArchive(['projects/pulse-web-app'], 'projects/_test_bundle.zip');
  assert.ok(created.fileCount >= 3);
  assert.ok(created.size > 100);

  const inspection = await inspectArchive('projects/_test_bundle.zip');
  assert.equal(inspection.integrityValid, true);
  assert.equal(inspection.securityChecks.pathTraversalBlocked, 0);
  const htmlEntry = inspection.entries.find((e) => e.path.endsWith('index.html'));
  assert.ok(htmlEntry);
  assert.ok(htmlEntry!.compressedSize > 0);

  const extracted = await extractArchive('projects/_test_bundle.zip', 'projects/_test_extracted');
  assert.ok(extracted.extractedFiles >= 3);

  await deleteToRecycleBin('projects/_test_bundle.zip', true);
  await deleteToRecycleBin('projects/_test_extracted', true);
});

test('apkEngine builds, parses binary AXML/ARSC/DEX, traces UI button to DEX method, and repackages', async () => {
  const sampleApkRel = await ensureSampleApkExists();
  const hex = await readHexSlice(sampleApkRel, 0, 4);
  // Real ZIP/APK magic header PK\x03\x04
  assert.deepEqual(hex.bytes, [0x50, 0x4b, 0x03, 0x04]);

  const report = await analyzeApkFile(sampleApkRel);
  assert.equal(report.manifest.packageName, 'com.aimanager.fieldops');
  assert.equal(report.manifest.sourceKind, 'decoded-axml');
  assert.ok(report.dexFiles.length >= 1);
  assert.equal(report.dexFiles[0].version, '035');
  assert.ok(report.dexFiles[0].classes.some((c) => c.className === 'com.aimanager.fieldops.MainActivity'));
  assert.ok(report.resources.length >= 5);
  assert.ok(report.layouts.length >= 2);

  // Locate the Run Workspace Sync button node and trace it to MainActivity.onRunSyncClicked
  const mainScreen = report.layouts.find((l) => l.screenName === 'activity_main');
  assert.ok(mainScreen);
  const syncButton = mainScreen!.rootNode.children.find((c) => c.onClick === 'onRunSyncClicked');
  assert.ok(syncButton);

  const trace = traceLayoutElementToCode(report.id, mainScreen!.layoutFile, syncButton!.id);
  assert.ok(trace.candidates.length >= 1);
  assert.equal(trace.candidates[0].methodName, 'onRunSyncClicked');
  assert.equal(trace.candidates[0].confidence, 'High');

  const editedLayoutXml = mainScreen!.rawXml.replace('Run Workspace Sync', 'Launch Live Sync v2');
  const rebuilt = await repackageAndSignApk(
    report.id,
    [
      { entryPath: 'assets/config.json', content: JSON.stringify({ environment: 'verified-test' }) },
      { entryPath: mainScreen!.layoutFile, content: editedLayoutXml, encoding: 'axml' },
    ],
    'aimanager-dev-key',
    { 'string/app_name': 'FieldOps Rebuilt' },
  );
  assert.ok(rebuilt.size > 500);
  assert.equal(rebuilt.originalPreserved, report.originalPath);
  assert.ok(rebuilt.compiledEntries.some((e) => e.includes('Binary AXML')));

  const reanalyzed = await analyzeApkFile(rebuilt.outputPath);
  const rebuiltMain = reanalyzed.layouts.find((l) => l.screenName === 'activity_main');
  assert.ok(rebuiltMain);
  assert.ok(rebuiltMain!.rawXml.includes('Launch Live Sync v2'));
  assert.ok(reanalyzed.resources.some((r) => r.name === 'app_name' && r.value === 'FieldOps Rebuilt'));
  await deleteToRecycleBin(rebuilt.outputPath, true);
  await deleteToRecycleBin(reanalyzed.workingCopyPath, true);
});

test('executionEngine detects Node.js, executes real JS script, and blocks shell metacharacters', async () => {
  await ensureWorkspaceInitialized();
  const runtimes = await detectHostRuntimes();
  const nodeRt = runtimes.find((r) => r.id === 'nodejs');
  assert.equal(nodeRt?.available, true);

  const res = await executeWorkspaceFile('projects/script-lab/benchmark.js');
  assert.equal(res.exitCode, 0);
  assert.match(res.stdout, /Primes up to 100: 25 values/);

  await assert.rejects(
    () => runConfinedTerminalCommand('ls; rm -rf /'),
    /Shell metacharacters/,
  );
  await assert.rejects(
    () => runConfinedTerminalCommand('node -e "process.exit(1)"'),
    /is disabled/i,
  );
  await assert.rejects(
    () => runConfinedTerminalCommand('python3 -c "print(1)"'),
    /is disabled/i,
  );
  await assert.rejects(
    () => runConfinedTerminalCommand('find . -delete'),
    /is disabled/i,
  );
});

test('geminiAgent builds project index, detects patch conflicts before overwriting, and tracks 9-step workflow stages', async () => {
  await ensureWorkspaceInitialized();
  const {
    buildProjectIndex,
    createStagedPatch,
    deriveWorkflowStages,
    formatGeminiApiError,
    resolveStagedPatch,
  } = await import('../services/geminiAgent');

  const idx = await buildProjectIndex('projects/pulse-web-app', true);
  assert.ok(idx.totalFiles >= 3);
  assert.ok(idx.languages.some((l) => l.language === 'HTML'));
  assert.ok(idx.entryPoints.some((p) => p.endsWith('index.html')));

  // Verify conflict detection prevents silent overwrite when file changes on disk after staging
  const tmpPath = await createEntry('projects/script-lab', '_conflict_test.txt', 'file', 'line1\n');
  const patch = await createStagedPatch({
    filePath: tmpPath,
    title: 'Test patch',
    explanation: 'Update line1',
    modifiedContent: 'line1_patched\n',
    source: 'gemini-agent',
  });
  await writeTextFile(tmpPath, 'user_edited_concurrently\n');
  await assert.rejects(() => resolveStagedPatch(patch.id, 'apply', false), /Conflict detected/);

  // Force apply succeeds with auto-checkpoint
  const applied = await resolveStagedPatch(patch.id, 'apply', true);
  assert.equal(applied.patch.status, 'applied');
  assert.ok(applied.checkpointId);
  assert.equal((await readTextFile(tmpPath)).content, 'line1_patched\n');
  await deleteToRecycleBin(tmpPath, true);

  // Verify workflow stage mapping and Gemini error formatting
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
});

