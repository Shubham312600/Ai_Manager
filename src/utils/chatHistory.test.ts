import test from 'node:test';
import assert from 'node:assert/strict';
import type { AgentMessage } from '../types/workstation';
import {
  buildCloudChatMessagePayload,
  clearLocalChatHistory,
  loadLocalChatHistory,
  mergeChatHistories,
  sanitizeChatMessageId,
  saveLocalChatHistory,
} from './chatHistory';

function installMockLocalStorage() {
  const store = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(i: number) {
      return Array.from(store.keys())[i] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  return store;
}

test('chatHistory persists and reloads messages across tab switches and reloads', () => {
  installMockLocalStorage();
  const sample: AgentMessage[] = [
    { id: 'u_1', role: 'user', content: 'Analyze AndroidManifest.xml', timestamp: '2026-12-11T10:00:00.000Z' },
    {
      id: 'a_2',
      role: 'assistant',
      content: 'Found 3 exported activities.',
      model: 'gemini-3.5-flash-lite',
      timestamp: '2026-12-11T10:00:02.000Z',
    },
  ];
  saveLocalChatHistory(sample, 'user_abc');
  const loaded = loadLocalChatHistory('user_abc');
  assert.equal(loaded.length, 2);
  assert.equal(loaded[0].content, 'Analyze AndroidManifest.xml');
  assert.equal(loaded[1].model, 'gemini-3.5-flash-lite');

  clearLocalChatHistory('user_abc');
  assert.deepEqual(loadLocalChatHistory('user_abc'), []);
});

test('mergeChatHistories deduplicates by id, sorts chronologically, and preserves local tool calls', () => {
  const cloud: AgentMessage[] = [
    { id: 'u_1', role: 'user', content: 'Hello', timestamp: '2026-12-11T10:00:00.000Z' },
    { id: 'a_2', role: 'assistant', content: 'Hi!', model: 'gemini-3.5-flash-lite', timestamp: '2026-12-11T10:00:05.000Z' },
  ];
  const local: AgentMessage[] = [
    {
      id: 'a_2',
      role: 'assistant',
      content: 'Hi!',
      model: 'gemini-3.5-flash-lite',
      timestamp: '2026-12-11T10:00:05.000Z',
      workflowStages: ['Understand', 'Report'],
    },
    { id: 'u_3', role: 'user', content: 'Next task', timestamp: '2026-12-11T10:01:00.000Z' },
  ];
  const merged = mergeChatHistories(local, cloud);
  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.map((m) => m.id),
    ['u_1', 'a_2', 'u_3'],
  );
  assert.deepEqual(merged[1].workflowStages, ['Understand', 'Report']);
});

test('buildCloudChatMessagePayload enforces Firestore blueprint size bounds', () => {
  const payload = buildCloudChatMessagePayload('uid_123', {
    id: 'msg/invalid!id',
    role: 'assistant',
    content: 'x'.repeat(9500),
    model: 'gemini-3.5-flash-lite',
    error: 'e'.repeat(1500),
    timestamp: '2026-12-11T10:00:00.000Z',
  });
  assert.equal(payload.ownerId, 'uid_123');
  assert.equal(payload.content.length, 8000);
  assert.equal(payload.error.length, 1000);
  assert.match(sanitizeChatMessageId('msg/invalid!id'), /^[a-zA-Z0-9_-]+$/);
});
