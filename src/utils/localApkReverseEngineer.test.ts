import test from 'node:test';
import assert from 'node:assert/strict';
import type { ApkAnalysisReport } from '../types/workstation';
import {
  buildLocalApkAuditReport,
  extractEndpointsAndSecrets,
  runOnDeviceApkReverseEngineer,
  tryRunLocalAppControlOrRecall,
} from './localApkReverseEngineer';

function makeSampleApkReport(): ApkAnalysisReport {
  return {
    id: 'apk_test_1',
    fileName: 'SampleStream.apk',
    originalPath: 'apks/SampleStream.apk',
    workingCopyPath: 'apks/SampleStream.apk',
    fileSize: 12_400_000,
    sha256: 'abc123def456',
    analyzedAt: '2026-12-11T12:00:00.000Z',
    manifest: {
      packageName: 'com.demo.stream',
      versionName: '4.0.1',
      versionCode: '401',
      minSdkVersion: '24',
      targetSdkVersion: '31',
      appLabel: 'SampleStream',
      debuggable: true,
      permissions: [
        'android.permission.INTERNET',
        'android.permission.REQUEST_INSTALL_PACKAGES',
        'android.permission.CAMERA',
        'android.permission.READ_EXTERNAL_STORAGE',
        'android.permission.WRITE_EXTERNAL_STORAGE',
        'android.permission.ACCESS_FINE_LOCATION',
      ],
      activities: [
        { name: 'com.demo.stream.MainActivity', exported: true, isLauncher: true },
        { name: 'com.demo.stream.PlayerDeepLinkActivity', exported: true, isLauncher: false },
        { name: 'com.demo.stream.InternalSettingsActivity', exported: false, isLauncher: false },
      ],
      services: ['com.demo.stream.DownloadService'],
      receivers: ['com.demo.stream.BootReceiver'],
      providers: ['com.demo.stream.CacheFileProvider'],
      rawDecodedXml:
        '<manifest package="com.demo.stream"><application android:debuggable="true" android:allowBackup="true" android:usesCleartextTraffic="true"></application></manifest>',
      sourceKind: 'decoded-axml',
    },
    entries: [
      { path: 'AndroidManifest.xml', name: 'AndroidManifest.xml', isDirectory: false, size: 4200, compressedSize: 1500, compressionRatio: 64 },
      { path: 'classes.dex', name: 'classes.dex', isDirectory: false, size: 800000, compressedSize: 320000, compressionRatio: 60 },
      { path: 'lib/armeabi-v7a/libplayer.so', name: 'libplayer.so', isDirectory: false, size: 220000, compressedSize: 90000, compressionRatio: 59 },
    ],
    architectures: ['armeabi-v7a'],
    nativeLibraries: ['lib/armeabi-v7a/libplayer.so'],
    dexFiles: [
      {
        name: 'classes.dex',
        version: '035',
        fileSize: 800000,
        stringCount: 100,
        typeCount: 50,
        methodCount: 120,
        classCount: 2,
        strings: [
          'https://api.samplestream.example/v2/catalog',
          'http://insecure.samplestream.example/token',
          'https://schemas.android.com/apk/res/android',
          'PlayerEngine',
        ],
        classes: [
          {
            descriptor: 'Lcom/demo/stream/PlayerEngine;',
            className: 'com.demo.stream.PlayerEngine',
            packageName: 'com.demo.stream',
            superClass: 'java.lang.Object',
            methods: [
              { name: 'startPlayback', prototype: '(Ljava/lang/String;)V', accessFlags: 'public' },
              { name: 'decryptStreamKey', prototype: '([B)[B', accessFlags: 'private' },
            ],
            fields: [{ name: 'baseUrl', type: 'java.lang.String' }],
            referencedStrings: ['https://api.samplestream.example/v2/catalog'],
            reconstructedSmali: '.class public Lcom/demo/stream/PlayerEngine;\n.method public startPlayback(Ljava/lang/String;)V',
            reconstructedPseudoJava: 'public class PlayerEngine {\n  public void startPlayback(String url) {}\n}',
          },
          {
            descriptor: 'Lcom/demo/stream/MainActivity;',
            className: 'com.demo.stream.MainActivity',
            packageName: 'com.demo.stream',
            superClass: 'androidx.appcompat.app.AppCompatActivity',
            methods: [{ name: 'onCreate', prototype: '(Landroid/os/Bundle;)V', accessFlags: 'protected' }],
            fields: [],
            referencedStrings: [],
            reconstructedSmali: '.class public Lcom/demo/stream/MainActivity;',
            reconstructedPseudoJava: 'public class MainActivity extends AppCompatActivity {}',
          },
        ],
      },
    ],
    resources: [
      { idHex: '0x7f0b0001', type: 'string', name: 'api_host', value: 'https://cdn.samplestream.example/assets', qualifier: 'default' },
    ],
    layouts: [
      {
        layoutFile: 'res/layout/activity_main.xml',
        screenName: 'activity_main',
        linkedActivity: 'com.demo.stream.MainActivity',
        rawXml: '<LinearLayout/>',
        rootNode: {
          id: 'n0',
          viewClass: 'LinearLayout',
          resourceId: null,
          resourceIdHex: null,
          text: null,
          hint: null,
          contentDescription: null,
          onClick: null,
          layoutWidth: 'match_parent',
          layoutHeight: 'match_parent',
          bounds: { x: 0, y: 0, w: 320, h: 560 },
          attributes: {},
          children: [],
        },
      },
    ],
    certificate: {
      present: true,
      signatureScheme: 'v1 JAR Signature',
      signerEntry: 'META-INF/CERT.RSA',
      sha256Fingerprint: '11:22:33',
      subjectSummary: 'CN=Debug',
      note: 'v1 only',
    },
    limitations: [],
    obfuscationDetected: false,
  };
}

test('extractEndpointsAndSecrets filters XML namespaces and separates HTTPS vs cleartext HTTP', () => {
  const res = extractEndpointsAndSecrets(makeSampleApkReport());
  assert.ok(res.httpsUrls.includes('https://api.samplestream.example/v2/catalog'));
  assert.ok(res.httpsUrls.includes('https://cdn.samplestream.example/assets'));
  assert.ok(!res.httpsUrls.some((u) => u.includes('schemas.android.com')));
  assert.deepEqual(res.cleartextUrls, ['http://insecure.samplestream.example/token']);
});

test('buildLocalApkAuditReport surfaces real evidence-backed security findings', () => {
  const audit = buildLocalApkAuditReport(makeSampleApkReport());
  assert.equal(audit.modelUsed, 'on-device-static-analyzer');
  const ids = new Set(audit.findings.map((f) => f.id));
  assert.ok(ids.has('local_apk_debuggable'));
  assert.ok(ids.has('local_apk_cleartext_flag'));
  assert.ok(ids.has('local_apk_allow_backup'));
  assert.ok(ids.has('local_apk_high_risk_perms'));
  assert.ok(ids.has('local_apk_exported_activities'));
  assert.ok(ids.has('local_apk_old_target_sdk'));
  assert.ok(ids.has('local_apk_v1_only_sig'));
  assert.ok(ids.has('local_apk_cleartext_urls'));
  assert.ok(ids.has('local_apk_missing_arm64'));
});

test('runOnDeviceApkReverseEngineer produces full architecture report, targeted decompile, and search', () => {
  const report = makeSampleApkReport();

  const full = runOnDeviceApkReverseEngineer('Reverse engineer SampleStream.apk', report);
  assert.equal(full.engineLabel, 'On-Device Reverse Engineer (Local)');
  assert.match(full.reply, /com\.demo\.stream/);
  assert.match(full.reply, /PlayerDeepLinkActivity \[EXPORTED\]/);
  assert.match(full.reply, /REQUEST_INSTALL_PACKAGES/);
  assert.ok(full.toolCalls.length >= 2);

  const decompile = runOnDeviceApkReverseEngineer('decompile PlayerEngine', report);
  assert.match(decompile.reply, /public class PlayerEngine/);
  assert.match(decompile.reply, /\.method public startPlayback/);

  const search = runOnDeviceApkReverseEngineer('search decryptStreamKey', report);
  assert.match(search.reply, /com\.demo\.stream\.PlayerEngine/);

  const entries = runOnDeviceApkReverseEngineer('list apk files inside', report);
  assert.ok(entries.toolCalls.some((t) => t.toolName === 'list_apk_entries'));
  assert.match(entries.reply, /lib\/armeabi-v7a\/libplayer\.so/);
});

test('tryRunLocalAppControlOrRecall handles tool recall, theme switching, APK listing, and app navigation', () => {
  const recalled = tryRunLocalAppControlOrRecall('recall tool history', {
    availableApks: ['apks/SampleStream.apk'],
    activeApk: 'apks/SampleStream.apk',
    recentToolHistory: [
      {
        toolName: 'inspect_apk',
        args: { apkPath: 'apks/SampleStream.apk' },
        summary: 'Decoded SampleStream.apk',
        timestamp: '2026-12-11T04:00:00.000Z',
      },
    ],
  });
  assert.ok(recalled);
  assert.equal(recalled.toolCalls[0].toolName, 'recall_tool_history');
  assert.match(recalled.reply, /inspect_apk/);

  const theme = tryRunLocalAppControlOrRecall('switch to light theme', {
    availableApks: [],
    activeApk: null,
  });
  assert.ok(theme);
  assert.deepEqual(theme.clientActions[0], {
    type: 'set_theme',
    theme: 'light',
    label: 'Switch theme to light',
  });

  const navGit = tryRunLocalAppControlOrRecall('open github', {
    availableApks: [],
    activeApk: null,
  });
  assert.ok(navGit);
  assert.equal(navGit.clientActions[0].type, 'navigate');
  if (navGit.clientActions[0].type === 'navigate') {
    assert.equal(navGit.clientActions[0].destination, 'git');
  }

  const listApks = tryRunLocalAppControlOrRecall('list all apks', {
    availableApks: ['apks/a.apk', 'apks/b.apk'],
    activeApk: 'apks/a.apk',
  });
  assert.ok(listApks);
  assert.equal(listApks.toolCalls[0].toolName, 'list_apks');
  assert.match(listApks.reply, /apks\/b\.apk/);
});
