import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync } from 'fflate';
import { localWorkstation, resetLocalWorkstationForTests } from './localWorkstation';
import { isAiStudioPreviewUrl } from './api';

test('localWorkstation starts cleanly empty with zero dummy projects or APKs', () => {
  resetLocalWorkstationForTests();
  const overview = localWorkstation.getOverview();
  assert.equal(overview.stats.projectCount, 0);
  assert.equal(overview.stats.apkCount, 0);
  assert.equal(overview.storage.fileCount, 0);
  const root = localWorkstation.listFiles('');
  assert.deepEqual(
    root.entries.map((e) => e.name),
    ['apks', 'archives', 'projects'],
  );
});

test('localWorkstation supports file CRUD, recycle bin, checkpoints, archives, and isolated Live Preview', async () => {
  resetLocalWorkstationForTests();
  localWorkstation.createEntry('projects', 'my-app', 'folder');
  localWorkstation.createEntry('projects/my-app', 'index.html', 'file', '<link rel="stylesheet" href="./app.css"><script src="./app.js"></script>');
  localWorkstation.createEntry('projects/my-app', 'app.css', 'file', 'body { color: cyan; }');
  localWorkstation.createEntry('projects/my-app', 'app.js', 'file', 'console.log("hello", 2 + 2);');

  // Preview inlines local CSS and JS
  const html = localWorkstation.buildLocalPreviewHtml('projects/my-app/index.html');
  assert.ok(html?.includes('body { color: cyan; }'));
  assert.ok(html?.includes('console.log("hello", 2 + 2);'));

  // Browser fallback must not execute project code in the app's own context.
  assert.throws(
    () => localWorkstation.executeFile('projects/my-app/app.js'),
    /disabled until an isolated worker is configured/i,
  );

  // The local terminal must not simulate commands or mutate workspace state.
  assert.throws(
    () => localWorkstation.runTerminal('ls', 'projects/my-app'),
    /disabled until an isolated worker is configured/i,
  );

  const runtimeStatus = localWorkstation.getRuntimes().runtimes;
  assert.ok(runtimeStatus.length > 0);
  assert.ok(runtimeStatus.every((runtime) => !runtime.available && !runtime.sandboxed));
  assert.ok(runtimeStatus.every((runtime) => runtime.availabilityNote?.includes('isolated worker')));

  // Checkpoint + rollback
  const { checkpoint } = localWorkstation.createCheckpoint('projects/my-app', 'v1');
  localWorkstation.writeFile('projects/my-app/app.js', 'console.log("changed");');
  assert.equal(localWorkstation.readFile('projects/my-app/app.js').content, 'console.log("changed");');
  localWorkstation.rollbackCheckpoint(checkpoint.id);
  assert.equal(localWorkstation.readFile('projects/my-app/app.js').content, 'console.log("hello", 2 + 2);');

  // Archive create + inspect + extract
  const archive = await localWorkstation.createArchive(['projects/my-app'], 'archives/backup.zip');
  assert.equal(archive.fileCount, 3);
  const inspected = await localWorkstation.inspectArchive('archives/backup.zip');
  assert.equal(inspected.entryCount, 3);
  const extracted = await localWorkstation.extractArchive('archives/backup.zip', 'projects/restored');
  assert.equal(extracted.extractedFiles, 3);

  // Delete to recycle bin + restore
  const del = localWorkstation.deleteEntry('projects/restored', false);
  assert.equal(del.deleted, true);
  assert.ok(del.recycleEntry?.id);
  localWorkstation.restoreRecycleBin(del.recycleEntry!.id);
  assert.ok(localWorkstation.listFiles('projects').entries.some((e) => e.name === 'restored'));
});

test('localWorkstation inspects and repackages a user-uploaded APK locally', async () => {
  resetLocalWorkstationForTests();
  const encoder = new TextEncoder();
  const apkBytes = zipSync({
    'AndroidManifest.xml': encoder.encode(
      '<manifest package="com.user.realapp" android:versionCode="2" android:versionName="2.0"><uses-sdk android:minSdkVersion="24" android:targetSdkVersion="35"/><application android:label="RealApp"><activity android:name="com.user.realapp.MainActivity" android:exported="true"/></application></manifest>',
    ),
    'res/layout/activity_main.xml': encoder.encode(
      '<LinearLayout android:id="@+id/root"><Button android:id="@+id/btn_go" android:text="Go" android:onClick="onGo"/></LinearLayout>',
    ),
  });
  const saved = localWorkstation.saveUploadedBytes('realapp.apk', apkBytes, 'apks');
  const { report } = await localWorkstation.analyzeApk(saved.path);
  assert.equal(report.manifest.packageName, 'com.user.realapp');
  assert.equal(report.layouts.length, 1);

  const rebuilt = await localWorkstation.repackageApk(report.id, [
    { entryPath: 'assets/note.txt', content: 'rebuilt' },
  ]);
  assert.ok(rebuilt.outputPath.startsWith('apks/realapp_rebuilt_'));
  assert.ok(rebuilt.size > 100);

  // Verify File-backed uploadApk uses Blob random-access path
  const fileBuf = new Uint8Array(apkBytes.byteLength);
  fileBuf.set(apkBytes);
  const apkFile = new File([fileBuf.buffer], 'uploaded_game.apk', { type: 'application/octet-stream' });
  const uploaded = await localWorkstation.uploadApk(apkFile);
  assert.equal(uploaded.path, 'apks/uploaded_game.apk');
  assert.equal(uploaded.report.manifest.packageName, 'com.user.realapp');
});

test('isAiStudioPreviewUrl accurately identifies AI Studio auth-proxied preview URLs', () => {
  assert.equal(isAiStudioPreviewUrl('https://ais-pre-rpf3v6jix4cgqknkyeid5k-528403783033.asia-east1.run.app'), true);
  assert.equal(isAiStudioPreviewUrl('https://ais-dev-abc123-528403783033.asia-east1.run.app'), true);
  assert.equal(isAiStudioPreviewUrl('https://my-public-service-12345.a.run.app'), false);
  assert.equal(isAiStudioPreviewUrl(''), false);
});

test('normalizeApiBaseUrl normalizes bare hosts, LAN IPs, whitespace, and trailing /api suffixes', async () => {
  const { normalizeApiBaseUrl } = await import('./api');
  assert.equal(normalizeApiBaseUrl(''), '');
  assert.equal(normalizeApiBaseUrl('  my-service-123.a.run.app/  '), 'https://my-service-123.a.run.app');
  assert.equal(normalizeApiBaseUrl('https://my-service.run.app/api/overview'), 'https://my-service.run.app');
  assert.equal(normalizeApiBaseUrl('localhost:3000'), 'http://localhost:3000');
  assert.equal(normalizeApiBaseUrl('192.168.1.42:3000/'), 'http://192.168.1.42:3000');
  assert.throws(() => normalizeApiBaseUrl('ftp://invalid.host'), /http:\/\/ or https:\/\//i);
});

