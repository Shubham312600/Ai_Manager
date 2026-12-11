import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync } from 'fflate';
import {
  blobToRandomAccessSource,
  computeFastArchiveFingerprint,
  extractZipEntry,
  MAX_APK_SIZE_BYTES,
  readZipCentralDirectory,
  type RandomAccessSource,
} from './streamingZip';

test('streamingZip reads Central Directory and extracts only requested entry without reading large untouched payloads', async () => {
  const enc = new TextEncoder();
  // Include a 256 KB stored asset payload alongside a tiny AndroidManifest.xml
  const bigAsset = new Uint8Array(256 * 1024);
  for (let i = 0; i < bigAsset.length; i++) bigAsset[i] = i & 0xff;

  const zipBytes = zipSync({
    'AndroidManifest.xml': [enc.encode('<manifest package="com.test.bigapk"/>'), { level: 6 }],
    'assets/heavy_texture.pak': [bigAsset, { level: 0 }],
    'lib/arm64-v8a/libengine.so': [enc.encode('ELF_STUB'), { level: 6 }],
  });

  let totalBytesRead = 0;
  const trackingSource: RandomAccessSource = {
    size: zipBytes.byteLength,
    async readRange(offset: number, length: number): Promise<Uint8Array> {
      const start = Math.max(0, Math.min(offset, zipBytes.byteLength));
      const end = Math.max(start, Math.min(start + length, zipBytes.byteLength));
      totalBytesRead += end - start;
      return zipBytes.subarray(start, end);
    },
  };

  const entries = await readZipCentralDirectory(trackingSource);
  assert.equal(entries.length, 3);
  assert.ok(entries.some((e) => e.name === 'assets/heavy_texture.pak' && e.uncompressedSize === 256 * 1024));

  const manifestEntry = entries.find((e) => e.name === 'AndroidManifest.xml');
  assert.ok(manifestEntry);
  const manifestData = await extractZipEntry(trackingSource, manifestEntry);
  assert.equal(new TextDecoder().decode(manifestData), '<manifest package="com.test.bigapk"/>');

  // Verify we did NOT read the 256 KB asset payload (only tail + Central Directory + manifest slice)
  assert.ok(totalBytesRead < 70 * 1024, `Expected selective reads < 70 KB, got ${totalBytesRead} bytes`);
});

test('streamingZip works over Blob.slice and enforces 2 GB constant', async () => {
  assert.equal(MAX_APK_SIZE_BYTES, 2 * 1024 * 1024 * 1024);

  const enc = new TextEncoder();
  const zipBytes = zipSync({
    'AndroidManifest.xml': enc.encode('<manifest package="com.blob.apk"/>'),
  });
  const copy = new Uint8Array(zipBytes.byteLength);
  copy.set(zipBytes);
  const blob = new Blob([copy.buffer]);

  const src = blobToRandomAccessSource(blob);
  const entries = await readZipCentralDirectory(src);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].name, 'AndroidManifest.xml');

  const fp1 = await computeFastArchiveFingerprint(src);
  const fp2 = await computeFastArchiveFingerprint(src);
  assert.equal(fp1, fp2);
  assert.equal(fp1.length, 64);
});
