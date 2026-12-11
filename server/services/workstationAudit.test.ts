import test from 'node:test';
import assert from 'node:assert/strict';
import { executeAgentTool, sanitizeConversationHistory, type AgentActiveContext } from './geminiAgent';
import { createEntry, deleteToRecycleBin, renameEntry } from './workspaceFs';
import { runConfinedTerminalCommand } from './executionEngine';
import type { CompactApkAiSnapshot } from '../../src/utils/cloudSyncHelpers';

const MOCK_SNAPSHOT: CompactApkAiSnapshot = {
  id: 'apk_snap_demo',
  fileName: 'vault-client.apk',
  originalPath: 'apks/vault-client.apk',
  fileSize: 1_850_000,
  sha256: 'c'.repeat(64),
  analyzedAt: '2026-12-11T00:00:00.000Z',
  manifest: {
    packageName: 'com.vault.mobile',
    versionName: '3.1.0',
    versionCode: '310',
    minSdkVersion: '24',
    targetSdkVersion: '34',
    appLabel: 'VaultClient',
    debuggable: true,
    permissions: ['android.permission.INTERNET', 'android.permission.CAMERA'],
    activities: [
      { name: 'com.vault.mobile.LoginActivity', exported: true, isLauncher: true },
      { name: 'com.vault.mobile.VaultActivity', exported: false, isLauncher: false },
    ],
    services: ['com.vault.mobile.TokenRefreshService'],
    receivers: [],
    providers: [],
    rawDecodedXml:
      '<?xml version="1.0" encoding="utf-8"?><manifest package="com.vault.mobile"><application android:label="VaultClient" android:debuggable="true"/></manifest>',
    sourceKind: 'decoded-axml',
  },
  architectures: ['arm64-v8a'],
  nativeLibraries: ['lib/arm64-v8a/libvault.so'],
  certificate: {
    present: true,
    signatureScheme: 'v2',
    signerEntry: 'META-INF/CERT.RSA',
    sha256Fingerprint: 'd'.repeat(64),
    subjectSummary: 'CN=VaultClient',
    note: 'Signed APK',
  },
  obfuscationDetected: false,
  limitations: [],
  entries: [
    { path: 'AndroidManifest.xml', size: 1400, isDirectory: false },
    { path: 'res/layout/activity_login.xml', size: 950, isDirectory: false },
    { path: 'classes.dex', size: 420000, isDirectory: false },
  ],
  resources: [
    {
      idHex: '0x7f0e0001',
      type: 'string',
      name: 'api_url',
      value: 'http://insecure.vault.internal/api',
      qualifier: 'default',
    },
  ],
  layouts: [
    {
      layoutFile: 'res/layout/activity_login.xml',
      screenName: 'activity_login',
      linkedActivity: 'com.vault.mobile.LoginActivity',
      rawXml:
        '<LinearLayout><Button android:id="@id/btn_unlock" android:text="Unlock Vault" android:onClick="onUnlockClick"/></LinearLayout>',
    },
  ],
  dexFiles: [
    {
      name: 'classes.dex',
      version: '039',
      fileSize: 420000,
      stringCount: 95,
      typeCount: 22,
      methodCount: 44,
      classCount: 12,
      strings: ['http://insecure.vault.internal/api', 'onUnlockClick', 'X-Vault-Secret'],
      classes: [
        {
          descriptor: 'Lcom/vault/mobile/LoginActivity;',
          className: 'com.vault.mobile.LoginActivity',
          packageName: 'com.vault.mobile',
          superClass: 'android.app.Activity',
          methods: [
            { name: 'onCreate', prototype: '(Landroid/os/Bundle;)V', accessFlags: 'protected' },
            { name: 'onUnlockClick', prototype: '(Landroid/view/View;)V', accessFlags: 'public' },
          ],
          fields: [{ name: 'apiEndpoint', type: 'java.lang.String' }],
          referencedStrings: ['http://insecure.vault.internal/api', 'X-Vault-Secret'],
          reconstructedSmali: '.class public Lcom/vault/mobile/LoginActivity;\n.method public onUnlockClick(Landroid/view/View;)V\n.end method',
          reconstructedPseudoJava: 'public class LoginActivity extends Activity {\n  public void onUnlockClick(View v) {}\n}',
        },
      ],
    },
  ],
};

test('sanitizeConversationHistory trims empty messages, coalesces consecutive roles, and caps at 20 turns', () => {
  const raw = [
    { role: 'user' as const, content: 'First' },
    { role: 'user' as const, content: 'Second user line' },
    { role: 'assistant' as const, content: '   ' },
    { role: 'assistant' as const, content: 'Reply A' },
    { role: 'assistant' as const, content: 'Reply B' },
  ];
  const clean = sanitizeConversationHistory(raw);
  assert.equal(clean.length, 2);
  assert.equal(clean[0].role, 'user');
  assert.match(clean[0].parts[0].text, /First[\s\S]+Second user line/);
  assert.equal(clean[1].role, 'model');
  assert.match(clean[1].parts[0].text, /Reply A[\s\S]+Reply B/);

  const longHistory = Array.from({ length: 30 }, (_, i) => ({
    role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: `Turn ${i}`,
  }));
  const trimmed = sanitizeConversationHistory(longHistory);
  assert.equal(trimmed.length, 20);
  assert.equal(trimmed[0].parts[0].text, 'Turn 10');
});

test('Gemini APK reverse-engineering tools inspect, read, search, and trace client/cloud APK snapshots', async () => {
  const ctx: AgentActiveContext = {
    activeApk: 'apks/vault-client.apk',
    availableApks: ['apks/vault-client.apk'],
    apkSnapshots: [MOCK_SNAPSHOT],
  };
  const stagedIds: string[] = [];

  const listed = (await executeAgentTool('list_apks', {}, stagedIds, ctx)).result as {
    apks: { path: string; source: string }[];
  };
  assert.ok(listed.apks.some((a) => a.path === 'apks/vault-client.apk'));

  const inspected = (await executeAgentTool('inspect_apk', { apkPath: 'apks/vault-client.apk' }, stagedIds, ctx))
    .result as {
    packageName: string;
    debuggable: boolean;
    dexClasses: { className: string }[];
  };
  assert.equal(inspected.packageName, 'com.vault.mobile');
  assert.equal(inspected.debuggable, true);
  assert.ok(inspected.dexClasses.some((c) => c.className === 'com.vault.mobile.LoginActivity'));

  const manifestEntry = (
    await executeAgentTool(
      'read_apk_entry',
      { apkPath: 'apks/vault-client.apk', entryPath: 'AndroidManifest.xml' },
      stagedIds,
      ctx,
    )
  ).result as { numberedContent: string };
  assert.match(manifestEntry.numberedContent, /com\.vault\.mobile/);

  const dexClass = (
    await executeAgentTool(
      'inspect_apk_dex_class',
      { apkPath: 'apks/vault-client.apk', classQuery: 'LoginActivity' },
      stagedIds,
      ctx,
    )
  ).result as { totalMatches: number; classes: { className: string; reconstructedSmali: string }[] };
  assert.equal(dexClass.totalMatches, 1);
  assert.match(dexClass.classes[0].reconstructedSmali, /onUnlockClick/);

  const searchRes = (
    await executeAgentTool(
      'search_apk',
      { apkPath: 'apks/vault-client.apk', query: 'insecure.vault.internal' },
      stagedIds,
      ctx,
    )
  ).result as { totalHits: number; matchedStrings: unknown[]; matchedResources: unknown[] };
  assert.ok(searchRes.totalHits >= 2);
  assert.ok(searchRes.matchedStrings.length >= 1);
  assert.ok(searchRes.matchedResources.length >= 1);
});

test('workspaceFs protects top-level system folders from delete/rename and prevents silent overwrite', async () => {
  await assert.rejects(() => deleteToRecycleBin('projects', false), /Protected workspace directory/i);
  await assert.rejects(() => renameEntry('apks', 'apks_renamed'), /Protected workspace directory/i);

  const probeName = `__unit_test_overwrite_${Date.now()}.txt`;
  const createdRel = await createEntry('projects', probeName, 'file', 'v1');
  try {
    await assert.rejects(() => createEntry('projects', probeName, 'file', 'v2'), /already exists/i);
  } finally {
    await deleteToRecycleBin(createdRel, true);
  }
});

test('runConfinedTerminalCommand blocks --eval= and -e inline execution bypasses', async () => {
  await assert.rejects(
    () => runConfinedTerminalCommand('node --eval=console.log(1)', 'projects'),
    /disabled/i,
  );
  await assert.rejects(
    () => runConfinedTerminalCommand('python3 -cprint(1)', 'projects'),
    /disabled/i,
  );
});
