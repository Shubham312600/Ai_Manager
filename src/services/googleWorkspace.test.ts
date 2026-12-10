import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeBase64Url,
  encodeMimeMessageBase64Url,
  extractEmailHeader,
  extractPlainTextBody,
  getPickerOrigin,
} from './googleWorkspace';

test('encodeMimeMessageBase64Url & decodeBase64Url round-trip UTF-8 email safely', () => {
  const encoded = encodeMimeMessageBase64Url('dev@example.com', 'APK Build Ready', 'Hello team — build passed!');
  assert.ok(!encoded.includes('+'));
  assert.ok(!encoded.includes('/'));
  assert.ok(!encoded.endsWith('='));

  const decoded = decodeBase64Url(encoded);
  assert.ok(decoded.includes('To: dev@example.com\r\n'));
  assert.ok(decoded.includes('Subject: APK Build Ready\r\n'));
  assert.ok(decoded.includes('Hello team — build passed!'));
});

test('encodeMimeMessageBase64Url strips header injection CRLF from To and Subject', () => {
  const encoded = encodeMimeMessageBase64Url('user@example.com\r\nBcc: evil@attacker.test', 'Hi\r\nCc: bad@x.com', 'Body');
  const decoded = decodeBase64Url(encoded);
  assert.ok(!decoded.includes('\r\nBcc:'));
  assert.ok(!decoded.includes('\r\nCc:'));
});

test('extractEmailHeader performs case-insensitive lookup', () => {
  const headers = [
    { name: 'From', value: 'CI Bot <ci@example.com>' },
    { name: 'subject', value: 'Release v1.0' },
  ];
  assert.equal(extractEmailHeader(headers, 'FROM'), 'CI Bot <ci@example.com>');
  assert.equal(extractEmailHeader(headers, 'Subject'), 'Release v1.0');
  assert.equal(extractEmailHeader(headers, 'Cc'), '');
});

test('extractPlainTextBody prefers text/plain and strips HTML fallback safely', () => {
  const plainB64 = Buffer.from('Plain text message', 'utf8').toString('base64url');
  const htmlB64 = Buffer.from('<script>alert(1)</script><p>Hello <b>World</b></p>', 'utf8').toString('base64url');

  const multi = extractPlainTextBody({
    mimeType: 'multipart/alternative',
    parts: [
      { mimeType: 'text/html', body: { data: htmlB64 } },
      { mimeType: 'text/plain', body: { data: plainB64 } },
    ],
  });
  assert.equal(multi, 'Plain text message');

  const htmlOnly = extractPlainTextBody({
    mimeType: 'text/html',
    body: { data: htmlB64 },
  });
  assert.equal(htmlOnly, 'Hello World');
  assert.ok(!htmlOnly.includes('alert'));
});

test('getPickerOrigin uses outermost ancestor origin when embedded in iframe', () => {
  assert.equal(
    getPickerOrigin({
      origin: 'https://inner.example.com',
      ancestorOrigins: ['https://middle.example.com', 'https://aistudio.google.com'],
    }),
    'https://aistudio.google.com',
  );
  assert.equal(getPickerOrigin({ origin: 'https://localhost:3000' }), 'https://localhost:3000');
});
