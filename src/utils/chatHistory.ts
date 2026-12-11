import type { AgentMessage } from '../types/workstation';

const CHAT_HISTORY_KEY_PREFIX = 'ai_manager_gemini_chat_v1';
const MAX_PERSISTED_MESSAGES = 100;
const MAX_CONTENT_CHARS = 8000;
const MAX_ERROR_CHARS = 1000;

function getStorageKey(uid?: string | null): string {
  const safeUid = uid && /^[a-zA-Z0-9_-]{1,128}$/.test(uid) ? uid : 'local';
  return `${CHAT_HISTORY_KEY_PREFIX}:${safeUid}`;
}

export function sanitizeAgentMessage(raw: unknown): AgentMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 120) : '';
  const role = obj.role === 'user' || obj.role === 'assistant' ? obj.role : null;
  if (!id || !role) return null;

  const content = typeof obj.content === 'string' ? obj.content.slice(0, MAX_CONTENT_CHARS) : '';
  const timestamp =
    typeof obj.timestamp === 'string' && obj.timestamp.trim()
      ? obj.timestamp.trim().slice(0, 64)
      : new Date().toISOString();

  const msg: AgentMessage = {
    id,
    role,
    content,
    timestamp,
  };

  if (typeof obj.model === 'string' && obj.model.trim()) {
    msg.model = obj.model.trim().slice(0, 80);
  }
  if (typeof obj.error === 'string' && obj.error.trim()) {
    msg.error = obj.error.trim().slice(0, MAX_ERROR_CHARS);
  }
  if (Array.isArray(obj.workflowStages)) {
    msg.workflowStages = obj.workflowStages
      .filter((s): s is string => typeof s === 'string')
      .slice(0, 16);
  }
  if (Array.isArray(obj.stagedPatchIds)) {
    msg.stagedPatchIds = obj.stagedPatchIds
      .filter((s): s is string => typeof s === 'string')
      .slice(0, 20);
  }
  if (Array.isArray(obj.toolCalls)) {
    msg.toolCalls = obj.toolCalls
      .filter((tc): tc is NonNullable<AgentMessage['toolCalls']>[number] => Boolean(tc && typeof tc === 'object'))
      .slice(0, 25);
  }

  return msg;
}

export function mergeChatHistories(localMessages: AgentMessage[], cloudMessages: AgentMessage[]): AgentMessage[] {
  const byId = new Map<string, AgentMessage>();
  for (const m of cloudMessages) {
    const clean = sanitizeAgentMessage(m);
    if (clean) byId.set(clean.id, clean);
  }
  for (const m of localMessages) {
    const clean = sanitizeAgentMessage(m);
    if (!clean) continue;
    const existing = byId.get(clean.id);
    if (!existing) {
      byId.set(clean.id, clean);
    } else {
      // Preserve richer local metadata (e.g., toolCalls, workflowStages, stagedPatchIds) if present
      byId.set(clean.id, {
        ...existing,
        ...clean,
        toolCalls: clean.toolCalls ?? existing.toolCalls,
        workflowStages: clean.workflowStages ?? existing.workflowStages,
        stagedPatchIds: clean.stagedPatchIds ?? existing.stagedPatchIds,
      });
    }
  }
  return Array.from(byId.values())
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id))
    .slice(-MAX_PERSISTED_MESSAGES);
}

export function loadLocalChatHistory(uid?: string | null): AgentMessage[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const primaryKey = getStorageKey(uid);
    const primaryRaw = localStorage.getItem(primaryKey);
    const primaryList = primaryRaw ? (JSON.parse(primaryRaw) as unknown[]) : [];
    const parsedPrimary = Array.isArray(primaryList)
      ? primaryList.map(sanitizeAgentMessage).filter((m): m is AgentMessage => m !== null)
      : [];

    // If signed in and scoped history is empty, inherit any guest local messages so signing in doesn't appear to wipe chat
    if (uid && parsedPrimary.length === 0) {
      const guestRaw = localStorage.getItem(getStorageKey(null));
      if (guestRaw) {
        const guestList = JSON.parse(guestRaw) as unknown[];
        if (Array.isArray(guestList)) {
          return guestList
            .map(sanitizeAgentMessage)
            .filter((m): m is AgentMessage => m !== null)
            .slice(-MAX_PERSISTED_MESSAGES);
        }
      }
    }
    return parsedPrimary.slice(-MAX_PERSISTED_MESSAGES);
  } catch {
    return [];
  }
}

export function saveLocalChatHistory(messages: AgentMessage[], uid?: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const trimmed = messages
      .map(sanitizeAgentMessage)
      .filter((m): m is AgentMessage => m !== null)
      .slice(-MAX_PERSISTED_MESSAGES);
    localStorage.setItem(getStorageKey(uid), JSON.stringify(trimmed));
  } catch {
    // Ignore quota errors
  }
}

export function clearLocalChatHistory(uid?: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(getStorageKey(uid));
    if (uid) {
      localStorage.removeItem(getStorageKey(null));
    }
  } catch {
    // Ignore storage errors
  }
}

export function sanitizeChatMessageId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  return cleaned || `msg_${Date.now()}`;
}

export function buildCloudChatMessagePayload(uid: string, msg: AgentMessage) {
  return {
    ownerId: uid,
    role: msg.role,
    content: (msg.content || '').slice(0, MAX_CONTENT_CHARS),
    model: (msg.model || '').slice(0, 80),
    error: (msg.error || '').slice(0, MAX_ERROR_CHARS),
    clientTimestamp: (msg.timestamp || new Date().toISOString()).slice(0, 64),
  };
}
