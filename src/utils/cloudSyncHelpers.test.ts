import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCloudApkRecordPayload,
  buildCloudWorkspaceFilePayload,
  buildCompactApkSnapshot,
  MAX_CLOUD_FILE_TEXT_CHARS,
  pathToFirestoreDocId,
} from './cloudSyncHelpers';
import type { ApkAnalysisReport } from '../types/workstation';

function createMockApkReport(): ApkAnalysisReport {
  const bigSmali = '.class public Lcom/example/Pay;\n' + 'const-string v0, "secret_endpoint"\n'.repeat(120);
  const bigXml = '<LinearLayout>' + '<TextView android:text="hello" />'.repeat(250) + '</LinearLayout>';
  return {
    id: 'apk_test_1',
    fileName: 'sample-release.apk',
    originalPath: 'apks/sample-release.apk',
    workingCopyPath: 'working_copies/sample-release.apk',
    fileSize: 4_250_000,
    sha256: 'a'.repeat(64),
    analyzedAt: '2026-12-11T00:00:00.000Z',
    manifest: {
      packageName: 'com.demo.payments',
      versionName: '2.4.1',
      versionCode: '241',
      minSdkVersion: '24',
      targetSdkVersion: '34',
      appLabel: 'DemoPay',
      debuggable: true,
      permissions: ['android.permission.INTERNET', 'android.permission.READ_CONTACTS'],
      activities: [
        { name: 'com.demo.payments.MainActivity', exported: true, isLauncher: true },
        { name: 'com.demo.payments.CheckoutActivity', exported: false, isLauncher: false },
      ],
      services: ['com.demo.payments.SyncService'],
      receivers: ['com.demo.payments.BootReceiver'],
      providers: [],
      rawDecodedXml: '<manifest package="com.demo.payments">' + ' '.repeat(100) + '</manifest>',
      sourceKind: 'decoded-axml',
    },
    architectures: ['arm64-v8a', 'armeabi-v7a'],
    nativeLibraries: ['lib/arm64-v8a/libcrypto.so'],
    certificate: {
      present: true,
      signatureScheme: 'v1+v2',
      signerEntry: 'META-INF/CERT.RSA',
      sha256Fingerprint: 'b'.repeat(64),
      subjectSummary: 'CN=DemoPay',
      note: 'Signed APK',
    },
    obfuscationDetected: false,
    limitations: ['Static inspection only'],
    entries: Array.from({ length: 400 }, (_, i) => ({
      name: `ic_${i}.png`,
      path: `res/drawable/ic_${i}.png`,
      size: 1024,
      compressedSize: 512,
      isDirectory: false,
      compressionRatio: 50,
    })),
    resources: [
      { idHex: '0x7f0e0001', type: 'string', name: 'api_base', value: 'https://api.demopay.test', qualifier: 'default' },
    ],
    layouts: Array.from({ length: 15 }, (_, i) => ({
      layoutFile: `res/layout/screen_${i}.xml`,
      screenName: `screen_${i}`,
      linkedActivity: 'com.demo.payments.MainActivity',
      rawXml: bigXml,
      rootNode: {
        id: `node_${i}`,
        viewClass: 'LinearLayout',
        resourceId: null,
        resourceIdHex: null,
        text: null,
        hint: null,
        contentDescription: null,
        onClick: null,
        layoutWidth: 'match_parent',
        layoutHeight: 'match_parent',
        bounds: { x: 0, y: 0, w: 360, h: 640 },
        attributes: {},
        children: [],
      },
    })),
    dexFiles: [
      {
        name: 'classes.dex',
        version: '039',
        fileSize: 800_000,
        stringCount: 1500,
        typeCount: 250,
        methodCount: 900,
        classCount: 120,
        strings: Array.from({ length: 220 }, (_, i) => `https://endpoint-${i}.demopay.test`),
        classes: Array.from({ length: 70 }, (_, i) => ({
          descriptor: `Lcom/demo/payments/Handler${i};`,
          className: `com.demo.payments.Handler${i}`,
          packageName: 'com.demo.payments',
          superClass: 'java.lang.Object',
          methods: [{ name: 'handle', prototype: '()V', accessFlags: 'public' }],
          fields: [{ name: 'token', type: 'java.lang.String' }],
          referencedStrings: ['https://api.demopay.test/v1/pay'],
          reconstructedSmali: bigSmali,
          reconstructedPseudoJava: `public class Handler${i} {\n` + '  void run() {}\n'.repeat(120) + '}',
        })),
      },
    ],
  };
}

test('pathToFirestoreDocId produces deterministic Firestore-safe IDs', () => {
  const id1 = pathToFirestoreDocId('projects/my app/src/main.ts');
  const id2 = pathToFirestoreDocId('/projects/my app/src/main.ts/');
  const id3 = pathToFirestoreDocId('projects/my app/src/other.ts');

  assert.equal(id1, id2);
  assert.notEqual(id1, id3);
  assert.match(id1, /^[a-zA-Z0-9_-]{1,128}$/);
});

test('buildCloudWorkspaceFilePayload keeps text files intact and downgrades large binaries to metadata-only', () => {
  const textPayload = buildCloudWorkspaceFilePayload('uid_123', {
    path: 'projects/app/index.ts',
    content: 'console.log("hello");',
    size: 21,
  });
  assert.equal(textPayload.encoding, 'utf8');
  assert.equal(textPayload.content, 'console.log("hello");');
  assert.equal(textPayload.isBinary, false);

  const bigBinary = buildCloudWorkspaceFilePayload('uid_123', {
    path: 'apks/large.apk',
    isBinary: true,
    encoding: 'base64',
    content: 'A'.repeat(MAX_CLOUD_FILE_TEXT_CHARS + 500),
    size: 2_500_000,
  });
  assert.equal(bigBinary.encoding, 'metadata-only');
  assert.equal(bigBinary.content, '');
  assert.equal(bigBinary.size, 2_500_000);
});

test('buildCompactApkSnapshot trims large reports progressively to stay bounded', () => {
  const report = createMockApkReport();
  const compact = buildCompactApkSnapshot(report, 45_000);

  assert.equal(compact.manifest.packageName, 'com.demo.payments');
  assert.ok(compact.dexFiles[0].classes.length <= 35);
  assert.ok(compact.layouts.length <= 8);
  assert.ok(compact.entries.length <= 200);
});

test('buildCloudApkRecordPayload always caps summaryJson under Firestore limits', () => {
  const report = createMockApkReport();
  const record = buildCloudApkRecordPayload('uid_123', report);

  assert.equal(record.ownerId, 'uid_123');
  assert.equal(record.packageName, 'com.demo.payments');
  assert.ok(record.summaryJson.length <= 180_000);
  const parsed = JSON.parse(record.summaryJson);
  assert.equal(parsed.fileName, 'sample-release.apk');
});
