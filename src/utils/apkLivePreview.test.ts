import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSimpleLineDiff,
  findNodeLineInXml,
  formatAndroidColor,
  insertWidgetIntoLayoutXml,
  parseAndroidLayoutXml,
  resolveApkResourceValue,
  updateNodeAttributeInXml,
} from './apkLivePreview';
import type { ApkResourceEntry } from '../types/workstation';

const SAMPLE_XML = `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
  android:id="@id/root_main_container (0x7f080001)"
  android:orientation="vertical"
  android:layout_width="match_parent"
  android:layout_height="match_parent">
  <TextView
    android:id="@id/tv_header_status (0x7f080002)"
    android:text="@string/header_title"
    android:textColor="#FF22D3EE"
    android:layout_width="match_parent"
    android:layout_height="wrap_content">
  </TextView>
  <Button
    android:id="@id/btn_run_sync (0x7f080004)"
    android:text="Run Workspace Sync"
    android:onClick="onRunSyncClicked"
    android:layout_width="match_parent"
    android:layout_height="wrap_content">
  </Button>
</LinearLayout>`;

const SAMPLE_RESOURCES: ApkResourceEntry[] = [
  { idHex: '0x7f0e0001', type: 'string', name: 'header_title', value: 'FieldOps Live Console', qualifier: 'default' },
  { idHex: '0x7f080004', type: 'id', name: 'btn_run_sync', value: 'Run Workspace Sync', qualifier: 'default' },
];

test('parseAndroidLayoutXml parses hierarchy, resolves ARSC strings, and validates errors', () => {
  const parsed = parseAndroidLayoutXml(SAMPLE_XML, SAMPLE_RESOURCES);
  assert.equal(parsed.error, null);
  assert.equal(parsed.nodeCount, 3);
  assert.ok(parsed.rootNode);
  assert.equal(parsed.rootNode!.viewClass, 'LinearLayout');
  assert.equal(parsed.rootNode!.children.length, 2);
  assert.equal(parsed.rootNode!.children[0].text, 'FieldOps Live Console');
  assert.equal(parsed.rootNode!.children[1].onClick, 'onRunSyncClicked');

  // Override string resource dynamically
  const withOverride = parseAndroidLayoutXml(SAMPLE_XML, SAMPLE_RESOURCES, {
    'string/header_title': 'Patched Header v2',
  });
  assert.equal(withOverride.rootNode!.children[0].text, 'Patched Header v2');

  // Malformed XML returns error without throwing
  const broken = parseAndroidLayoutXml('<LinearLayout><Button android:text="Broken"></LinearLayout>');
  assert.equal(broken.rootNode, null);
  assert.match(broken.error ?? '', /Mismatched closing tag/i);
});

test('formatAndroidColor handles #AARRGGBB, #RRGGBB, and invalid references safely', () => {
  assert.equal(formatAndroidColor('#FF22D3EE'), '#22D3EEFF');
  assert.equal(formatAndroidColor('#8000FF00'), '#00FF0080');
  assert.equal(formatAndroidColor('#0891B2'), '#0891B2');
  assert.equal(formatAndroidColor('@color/primary'), undefined);
  assert.equal(formatAndroidColor(''), undefined);
});

test('updateNodeAttributeInXml updates existing attributes and inserts new ones', () => {
  const updatedText = updateNodeAttributeInXml(SAMPLE_XML, 'node_3', 'android:text', 'Launch Sync Now');
  const parsed1 = parseAndroidLayoutXml(updatedText, SAMPLE_RESOURCES);
  assert.equal(parsed1.error, null);
  assert.equal(parsed1.rootNode!.children[1].text, 'Launch Sync Now');

  const withBg = updateNodeAttributeInXml(updatedText, 'node_3', 'android:background', '#0E7490');
  const parsed2 = parseAndroidLayoutXml(withBg, SAMPLE_RESOURCES);
  assert.equal(parsed2.error, null);
  assert.equal(parsed2.rootNode!.children[1].background, '#0E7490');
});

test('insertWidgetIntoLayoutXml adds a valid child node inside root container', () => {
  const withSwitch = insertWidgetIntoLayoutXml(SAMPLE_XML, 'Switch', 1);
  const parsed = parseAndroidLayoutXml(withSwitch, SAMPLE_RESOURCES);
  assert.equal(parsed.error, null);
  assert.equal(parsed.nodeCount, 4);
  assert.equal(parsed.rootNode!.children[2].viewClass, 'Switch');
});

test('findNodeLineInXml and computeSimpleLineDiff accurately track lines and changes', () => {
  const line = findNodeLineInXml(SAMPLE_XML, 'node_3');
  assert.equal(line, 14);

  const edited = updateNodeAttributeInXml(SAMPLE_XML, 'node_3', 'android:text', 'Updated CTA');
  const diff = computeSimpleLineDiff(SAMPLE_XML, edited);
  assert.equal(diff.added, 1);
  assert.equal(diff.removed, 1);
  assert.ok(diff.items.some((i) => i.kind === 'added' && i.text.includes('Updated CTA')));
});

test('resolveApkResourceValue resolves hex and typed resource references', () => {
  assert.equal(resolveApkResourceValue('@string/header_title', SAMPLE_RESOURCES), 'FieldOps Live Console');
  assert.equal(resolveApkResourceValue('@0x7f0e0001', SAMPLE_RESOURCES), 'FieldOps Live Console');
  assert.equal(resolveApkResourceValue('Plain Text', SAMPLE_RESOURCES), 'Plain Text');
});

test('parseAndroidLayoutXml handles > inside quoted attributes and findNodeLineInXml skips comments', () => {
  const xmlWithCommentAndArrow = `<?xml version="1.0" encoding="utf-8"?>
<!-- <Button android:text="Commented out widget" /> -->
<LinearLayout android:orientation="vertical">
  <Button android:text="Next > Continue" />
</LinearLayout>`;

  const parsed = parseAndroidLayoutXml(xmlWithCommentAndArrow, []);
  assert.equal(parsed.error, null);
  assert.equal(parsed.nodeCount, 2);
  assert.equal(parsed.rootNode!.children[0].text, 'Next > Continue');

  const buttonLine = findNodeLineInXml(xmlWithCommentAndArrow, 'node_2');
  assert.equal(buttonLine, 4);
});

