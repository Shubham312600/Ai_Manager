import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Inbox,
  Mail,
  PenSquare,
  RefreshCw,
  Search,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import {
  encodeMimeMessageBase64Url,
  extractEmailHeader,
  extractPlainTextBody,
  type GmailHeader,
  type GmailMessagePart,
} from '../services/googleWorkspace';

interface GmailMessageSummary {
  id: string;
  threadId: string;
  subject: string;
  from: string;
  date: string;
  snippet: string;
  labelIds: string[];
}

interface GmailFullMessage extends GmailMessageSummary {
  to: string;
  bodyText: string;
}

interface GmailWorkspaceViewProps {
  workspaceAccessToken: string | null;
  onConnectWorkspace: () => Promise<void>;
  onDisconnectWorkspace: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export const GmailWorkspaceView: React.FC<GmailWorkspaceViewProps> = ({
  workspaceAccessToken,
  onConnectWorkspace,
  onDisconnectWorkspace,
  onNotify,
}) => {
  const [connecting, setConnecting] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [messages, setMessages] = useState<GmailMessageSummary[]>([]);
  const [selectedMessage, setSelectedMessage] = useState<GmailFullMessage | null>(null);

  // Compose state
  const [showCompose, setShowCompose] = useState(false);
  const [composeTo, setComposeTo] = useState('');
  const [composeSubject, setComposeSubject] = useState('');
  const [composeBody, setComposeBody] = useState('');

  // Mandatory confirmation modal for mutating Gmail operations
  const [pendingAction, setPendingAction] = useState<
    | null
    | { type: 'send'; to: string; subject: string; body: string }
    | { type: 'trash'; message: GmailMessageSummary }
  >(null);
  const [executingAction, setExecutingAction] = useState(false);

  const fetchMessages = useCallback(
    async (queryText = '') => {
      if (!workspaceAccessToken) return;
      setLoadingList(true);
      try {
        const params = new URLSearchParams({ maxResults: '15' });
        if (queryText.trim()) {
          params.set('q', queryText.trim());
        }
        const listRes = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?${params.toString()}`, {
          headers: { Authorization: `Bearer ${workspaceAccessToken}` },
        });
        if (listRes.status === 401) {
          onDisconnectWorkspace();
          throw new Error('Google Workspace session expired. Please sign in again.');
        }
        if (!listRes.ok) {
          const errJson = (await listRes.json().catch(() => ({}))) as { error?: { message?: string } };
          throw new Error(errJson.error?.message || `Gmail API error (${listRes.status})`);
        }
        const listData = (await listRes.json()) as { messages?: { id: string; threadId: string }[] };
        const refs = listData.messages ?? [];
        if (refs.length === 0) {
          setMessages([]);
          return;
        }

        const hydrated = await Promise.all(
          refs.map(async (ref): Promise<GmailMessageSummary | null> => {
            const metaParams = new URLSearchParams({ format: 'metadata' });
            metaParams.append('metadataHeaders', 'Subject');
            metaParams.append('metadataHeaders', 'From');
            metaParams.append('metadataHeaders', 'Date');
            const detailRes = await fetch(
              `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(ref.id)}?${metaParams.toString()}`,
              {
                headers: { Authorization: `Bearer ${workspaceAccessToken}` },
              },
            );
            if (!detailRes.ok) return null;
            const detail = (await detailRes.json()) as {
              id: string;
              threadId: string;
              snippet?: string;
              labelIds?: string[];
              payload?: { headers?: GmailHeader[] };
            };
            const headers = detail.payload?.headers;
            return {
              id: detail.id,
              threadId: detail.threadId,
              subject: extractEmailHeader(headers, 'Subject') || '(No Subject)',
              from: extractEmailHeader(headers, 'From') || 'Unknown Sender',
              date: extractEmailHeader(headers, 'Date') || '',
              snippet: detail.snippet || '',
              labelIds: detail.labelIds || [],
            };
          }),
        );

        setMessages(hydrated.filter((m): m is GmailMessageSummary => m !== null));
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Failed to load Gmail messages', 'error');
      } finally {
        setLoadingList(false);
      }
    },
    [workspaceAccessToken, onDisconnectWorkspace, onNotify],
  );

  const openMessage = useCallback(
    async (summary: GmailMessageSummary) => {
      if (!workspaceAccessToken) return;
      setLoadingMessage(true);
      try {
        const res = await fetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(summary.id)}?format=full`,
          {
            headers: { Authorization: `Bearer ${workspaceAccessToken}` },
          },
        );
        if (res.status === 401) {
          onDisconnectWorkspace();
          throw new Error('Google Workspace session expired. Please sign in again.');
        }
        if (!res.ok) {
          throw new Error(`Failed to read message (${res.status})`);
        }
        const detail = (await res.json()) as {
          id: string;
          threadId: string;
          snippet?: string;
          labelIds?: string[];
          payload?: GmailMessagePart;
        };
        const headers = detail.payload?.headers;
        setSelectedMessage({
          id: detail.id,
          threadId: detail.threadId,
          subject: extractEmailHeader(headers, 'Subject') || summary.subject,
          from: extractEmailHeader(headers, 'From') || summary.from,
          to: extractEmailHeader(headers, 'To') || '',
          date: extractEmailHeader(headers, 'Date') || summary.date,
          snippet: detail.snippet || summary.snippet,
          labelIds: detail.labelIds || summary.labelIds,
          bodyText: extractPlainTextBody(detail.payload) || detail.snippet || '(Empty message body)',
        });
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Failed to open email', 'error');
      } finally {
        setLoadingMessage(false);
      }
    },
    [workspaceAccessToken, onDisconnectWorkspace, onNotify],
  );

  useEffect(() => {
    if (workspaceAccessToken) {
      void fetchMessages(searchQuery);
    } else {
      setMessages([]);
      setSelectedMessage(null);
    }
  }, [workspaceAccessToken]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!pendingAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !executingAction) {
        setPendingAction(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingAction, executingAction]);

  const executeConfirmedAction = async () => {
    if (!pendingAction || !workspaceAccessToken) return;
    setExecutingAction(true);
    try {
      if (pendingAction.type === 'send') {
        const raw = encodeMimeMessageBase64Url(pendingAction.to, pendingAction.subject, pendingAction.body);
        const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${workspaceAccessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ raw }),
        });
        if (res.status === 401) {
          onDisconnectWorkspace();
          throw new Error('Google Workspace session expired. Please reconnect.');
        }
        if (!res.ok) {
          const errJson = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
          throw new Error(errJson.error?.message || `Failed to send email (${res.status})`);
        }
        setComposeTo('');
        setComposeSubject('');
        setComposeBody('');
        setShowCompose(false);
        onNotify(`Email sent to ${pendingAction.to}`);
      } else if (pendingAction.type === 'trash') {
        const res = await fetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(pendingAction.message.id)}/trash`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${workspaceAccessToken}` },
          },
        );
        if (res.status === 401) {
          onDisconnectWorkspace();
          throw new Error('Google Workspace session expired. Please reconnect.');
        }
        if (!res.ok) {
          throw new Error(`Failed to move message to Trash (${res.status})`);
        }
        if (selectedMessage?.id === pendingAction.message.id) {
          setSelectedMessage(null);
        }
        onNotify(`Moved "${pendingAction.message.subject}" to Trash`);
      }
      setPendingAction(null);
      await fetchMessages(searchQuery);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gmail action failed', 'error');
    } finally {
      setExecutingAction(false);
    }
  };

  return (
    <div className="p-6 lg:p-8 space-y-6 max-w-6xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-100 tracking-tight">Gmail Workspace</h2>
          <p className="text-sm text-slate-400 mt-1">
            Read, search, and send emails directly from your Google account. Sending or trashing messages always asks for confirmation.
          </p>
        </div>
        {workspaceAccessToken && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowCompose((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400"
            >
              <PenSquare className="w-3.5 h-3.5" />
              Compose
            </button>
            <button
              type="button"
              onClick={() => void fetchMessages(searchQuery)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-700 bg-slate-900 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingList ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={onDisconnectWorkspace}
              className="px-3 py-1.5 rounded-md border border-rose-500/40 bg-rose-500/10 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
            >
              Disconnect
            </button>
          </div>
        )}
      </div>

      {!workspaceAccessToken ? (
        <div className="bg-slate-900/90 border border-slate-800 rounded-lg p-8 max-w-xl mx-auto text-center space-y-5">
          <Mail className="w-10 h-10 text-cyan-400 mx-auto" />
          <div className="space-y-1.5">
            <h3 className="text-base font-semibold text-slate-100">Authorize Gmail &amp; Google Workspace</h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              Sign in with Google to access Gmail alongside Google Drive and Google Picker. Your OAuth token stays strictly in browser memory for this session.
            </p>
          </div>
          <div className="flex justify-center">
            <button
              type="button"
              disabled={connecting}
              onClick={async () => {
                setConnecting(true);
                try {
                  await onConnectWorkspace();
                } finally {
                  setConnecting(false);
                }
              }}
              className="inline-flex items-center gap-3 px-4 py-2.5 rounded-[4px] bg-white text-[#1F1F1F] border border-[#747775] text-sm font-medium hover:bg-slate-100 transition-colors disabled:opacity-60"
            >
              <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.49 12.27c0-.79-.07-1.55-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64Z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.28v3.1A12 12 0 0 0 12 24Z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.29a7.2 7.2 0 0 1 0-4.58v-3.1H1.28a12 12 0 0 0 0 10.78l4-3.1Z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.61l4 3.1c.95-2.84 3.6-4.95 6.72-4.95Z"
                />
              </svg>
              {connecting ? 'Connecting Google Workspace...' : 'Sign in with Google'}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          {/* Compose Form */}
          {showCompose && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!composeTo.trim() || !composeSubject.trim()) {
                  onNotify('Recipient email and subject are required.', 'error');
                  return;
                }
                setPendingAction({
                  type: 'send',
                  to: composeTo.trim(),
                  subject: composeSubject.trim(),
                  body: composeBody,
                });
              }}
              className="bg-slate-900/90 border border-cyan-500/40 rounded-lg p-5 space-y-3"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <Send className="w-4 h-4 text-cyan-400" />
                  Compose Email
                </h3>
                <button
                  type="button"
                  aria-label="Close compose form"
                  onClick={() => setShowCompose(false)}
                  className="p-1 text-slate-400 hover:text-slate-100"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <input
                  type="email"
                  required
                  aria-label="Recipient email"
                  value={composeTo}
                  onChange={(e) => setComposeTo(e.target.value)}
                  placeholder="To: recipient email address"
                  className="bg-slate-950 border border-slate-700 rounded px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                />
                <input
                  type="text"
                  required
                  aria-label="Email subject"
                  value={composeSubject}
                  onChange={(e) => setComposeSubject(e.target.value)}
                  placeholder="Subject"
                  className="bg-slate-950 border border-slate-700 rounded px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                />
              </div>
              <textarea
                rows={4}
                aria-label="Email body"
                value={composeBody}
                onChange={(e) => setComposeBody(e.target.value)}
                placeholder="Write your message..."
                className="w-full bg-slate-950 border border-slate-700 rounded p-3 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCompose(false)}
                  className="px-3 py-1.5 rounded border border-slate-700 text-xs text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-cyan-500 text-slate-950 text-xs font-semibold hover:bg-cyan-400"
                >
                  <Send className="w-3.5 h-3.5" />
                  Review &amp; Send
                </button>
              </div>
            </form>
          )}

          {/* Search bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void fetchMessages(searchQuery);
            }}
            className="flex gap-2"
          >
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                aria-label="Search Gmail messages"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Gmail (e.g. is:unread, from:github.com, APK)..."
                className="w-full bg-slate-900 border border-slate-700 rounded pl-8 pr-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>
            <button
              type="submit"
              className="px-3.5 py-2 rounded border border-slate-700 bg-slate-900 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              Search
            </button>
          </form>

          {/* Split Inbox & Reader */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-5 bg-slate-900/90 border border-slate-800 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between text-xs font-semibold text-slate-200">
                <span className="inline-flex items-center gap-2">
                  <Inbox className="w-4 h-4 text-cyan-400" />
                  Messages ({messages.length})
                </span>
              </div>
              <div className="divide-y divide-slate-800/80 max-h-[520px] overflow-y-auto">
                {messages.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    {loadingList ? 'Loading Gmail inbox...' : 'No messages matched your query.'}
                  </div>
                ) : (
                  messages.map((msg) => {
                    const active = selectedMessage?.id === msg.id;
                    return (
                      <button
                        key={msg.id}
                        type="button"
                        onClick={() => void openMessage(msg)}
                        className={`w-full text-left px-4 py-3 space-y-1 transition-colors hover:bg-slate-800/50 ${
                          active ? 'bg-cyan-500/10 border-l-2 border-cyan-400' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-100 truncate">{msg.subject}</span>
                        </div>
                        <div className="text-[11px] font-mono text-cyan-300 truncate">{msg.from}</div>
                        <div className="text-[11px] text-slate-400 line-clamp-2">{msg.snippet}</div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            <div className="lg:col-span-7 bg-slate-900/90 border border-slate-800 rounded-lg p-5 flex flex-col min-h-[360px]">
              {loadingMessage ? (
                <div className="m-auto text-xs text-slate-400">Loading message...</div>
              ) : selectedMessage ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-4">
                    <div className="space-y-1 min-w-0">
                      <h3 className="text-base font-semibold text-slate-100 break-words">{selectedMessage.subject}</h3>
                      <div className="text-xs font-mono text-slate-300 break-all">From: {selectedMessage.from}</div>
                      {selectedMessage.to && (
                        <div className="text-xs font-mono text-slate-400 break-all">To: {selectedMessage.to}</div>
                      )}
                      {selectedMessage.date && (
                        <div className="text-[11px] font-mono text-slate-500">{selectedMessage.date}</div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setPendingAction({ type: 'trash', message: selectedMessage })}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-rose-500/40 bg-rose-500/10 text-xs font-medium text-rose-300 hover:bg-rose-500/20 shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Move to Trash
                    </button>
                  </div>
                  <pre className="whitespace-pre-wrap break-words font-sans text-xs text-slate-200 leading-relaxed max-h-[380px] overflow-y-auto">
                    {selectedMessage.bodyText}
                  </pre>
                </div>
              ) : (
                <div className="m-auto text-center space-y-2 text-slate-500">
                  <Mail className="w-8 h-8 mx-auto text-slate-600" />
                  <div className="text-xs">Select a message from the list to read its contents.</div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Mandatory Confirmation Modal for Gmail mutations */}
      {pendingAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="gmail-confirm-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !executingAction) setPendingAction(null);
          }}
          className="fixed inset-0 z-50 bg-slate-950/80 flex items-center justify-center p-4"
        >
          <div className="bg-slate-900 border border-slate-700 rounded-lg max-w-md w-full p-5 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1.5">
                <h3 id="gmail-confirm-title" className="text-sm font-semibold text-slate-100">
                  {pendingAction.type === 'send' ? 'Confirm Send Email' : 'Confirm Move to Trash'}
                </h3>
                {pendingAction.type === 'send' ? (
                  <div className="text-xs text-slate-300 space-y-1">
                    <div>
                      <span className="text-slate-400">To:</span> {pendingAction.to}
                    </div>
                    <div>
                      <span className="text-slate-400">Subject:</span> {pendingAction.subject}
                    </div>
                    <p className="text-slate-400 pt-1 line-clamp-3">{pendingAction.body || '(Empty message)'}</p>
                  </div>
                ) : (
                  <p className="text-xs text-slate-300 leading-relaxed">
                    Move &ldquo;{pendingAction.message.subject}&rdquo; to your Gmail Trash?
                  </p>
                )}
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                disabled={executingAction}
                onClick={() => setPendingAction(null)}
                className="px-3 py-1.5 rounded border border-slate-700 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={executingAction}
                onClick={() => void executeConfirmedAction()}
                className={`px-3 py-1.5 rounded text-xs font-semibold ${
                  pendingAction.type === 'trash'
                    ? 'bg-rose-500 text-white hover:bg-rose-400'
                    : 'bg-cyan-500 text-slate-950 hover:bg-cyan-400'
                } disabled:opacity-50`}
              >
                {executingAction ? 'Working...' : pendingAction.type === 'send' ? 'Send Email' : 'Move to Trash'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
