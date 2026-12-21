import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, RotateCcw, Send } from 'lucide-react';
import { CHAT_ROLE_PRESETS } from '../lib/defaults.ts';
import { Aglc4LinkedText } from './Aglc4LinkedText.tsx';
import type { Aglc4ContextSource } from '../lib/aglc4Resolver.ts';
import type {
  ChatMessageRecord,
  ChatModelId,
  SearchRunRecord,
} from '../types/search.ts';
import { useAuth } from '../contexts/AuthContext.tsx';

interface ChatViewProps {
  activeRun: SearchRunRecord | null;
}

const CHAT_MODELS: Array<{ id: ChatModelId; label: string; role: string }> = [
  { id: 'gemini-4-hydrogen', label: 'gemini-4-hydrogen', role: 'Balanced Grounded Chat (Default)' },
  { id: 'gemini-4-neon', label: 'gemini-4-neon', role: 'Complex Reasoning' },
  { id: 'gemini-4-carbon', label: 'gemini-4-carbon', role: 'Deep Analytical Reasoning' },
  { id: 'gemini-3.1-flash-lite', label: 'gemini-3.1-flash-lite', role: 'Fast Low-Latency' },
];

const SESSION_ID = 'grounding-lab-primary';

function isSafeExternalUrl(url: string): boolean {
  return /^https?:\/\//i.test(String(url || '').trim());
}

export function ChatView({ activeRun }: ChatViewProps) {
  const { user, getAuthHeaders } = useAuth();
  const [model, setModel] = useState<ChatModelId>('gemini-4-hydrogen');
  const [rolePresetId, setRolePresetId] = useState(CHAT_ROLE_PRESETS[0].id);
  const [systemInstruction, setSystemInstruction] = useState(CHAT_ROLE_PRESETS[0].instruction);
  const [enableGoogleSearch, setEnableGoogleSearch] = useState(true);
  const [attachActiveRun, setAttachActiveRun] = useState(true);
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);
  const [input, setInput] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isSending]);

  // Load persisted chat history from PostgreSQL automatically
  useEffect(() => {
    let cancelled = false;
    async function loadHistory() {
      try {
        const headers = await getAuthHeaders();
        const resp = await fetch(`/api/chat/history?sessionId=${encodeURIComponent(SESSION_ID)}`, {
          headers,
        });
        if (!resp.ok) return;
        const data = await resp.json();
        if (!cancelled && Array.isArray(data.messages)) {
          setMessages(data.messages);
        }
      } catch {
        // non-fatal
      }
    }
    loadHistory();
    return () => {
      cancelled = true;
    };
  }, [user, getAuthHeaders]);

  const handleRoleChange = (nextId: string) => {
    setRolePresetId(nextId);
    const preset = CHAT_ROLE_PRESETS.find((p) => p.id === nextId);
    if (preset) setSystemInstruction(preset.instruction);
  };

  const handleClear = async () => {
    setMessages([]);
    setError(null);
    try {
      const headers = await getAuthHeaders();
      await fetch(`/api/chat/history/${encodeURIComponent(SESSION_ID)}`, {
        method: 'DELETE',
        headers,
      });
    } catch {
      // ignore
    }
  };

  const handleSend = async (e?: React.FormEvent, overridePrompt?: string) => {
    e?.preventDefault();
    const trimmed = (overridePrompt ?? input).trim();
    if (!trimmed || isSending) return;

    setError(null);
    const userMsg: ChatMessageRecord = {
      id: `local_u_${Date.now()}`,
      sessionId: SESSION_ID,
      role: 'user',
      model,
      systemInstruction,
      content: trimmed,
      createdAt: new Date().toISOString(),
    };

    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    if (!overridePrompt) setInput('');
    setIsSending(true);

    try {
      const headers = await getAuthHeaders();
      const attachedRunSummary =
        attachActiveRun && activeRun
          ? [
              `Title: ${activeRun.title}`,
              `Model: ${activeRun.config.model} (depth=${activeRun.config.searchDepth}, strictDomains=${Boolean(activeRun.config.strictDomains)})`,
              `Grounding Status: ${activeRun.groundingIntegrity?.status || 'unknown'}`,
              `Prompt: ${activeRun.resolvedPrompt}`,
              `Answer Excerpt:\n${activeRun.groundedAnswerText.slice(0, 3500)}`,
              activeRun.structuredOutput
                ? `Structured Output:\n${JSON.stringify(activeRun.structuredOutput).slice(0, 2000)}`
                : '',
              activeRun.sources.length > 0
                ? `Sources:\n${activeRun.sources
                    .slice(0, 15)
                    .map((s) => `[${s.index + 1}] ${s.title} (${s.domain}) — ${s.uri}`)
                    .join('\n')}`
                : '',
            ]
              .filter(Boolean)
              .join('\n\n')
          : '';

      const resp = await fetch('/api/chat/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          sessionId: SESSION_ID,
          model,
          systemInstruction,
          enableGoogleSearch,
          attachedRunSummary,
          history: messages.map((m) => ({ role: m.role, content: m.content })),
          message: trimmed,
        }),
      });

      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Chat request failed.');
      }

      const modelMsg: ChatMessageRecord = {
        id: `local_m_${Date.now()}`,
        sessionId: SESSION_ID,
        role: 'model',
        model: data.model || model,
        systemInstruction,
        content: data.reply || '',
        executedQueries: data.executedQueries || [],
        sources: data.sources || [],
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, modelMsg]);
    } catch (err: any) {
      setError(err?.message || 'Failed to send message.');
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[320px_1fr] divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800 bg-white dark:bg-slate-950 overflow-hidden">
      {/* Left: Model & Role Configuration */}
      <aside className="p-4 space-y-4 overflow-y-auto bg-slate-50/50 dark:bg-slate-900/30">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Grounded Research Chat
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Multi-turn Gemini conversation with optional live Google Search grounding, active run context attachment, and PostgreSQL history persistence.
          </p>
        </div>

        <div>
          <label
            htmlFor="chat-model-select"
            className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
          >
            Chat Model
          </label>
          <select
            id="chat-model-select"
            value={model}
            onChange={(e) => setModel(e.target.value as ChatModelId)}
            className="w-full px-2.5 py-2 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100"
          >
            {CHAT_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label} — {m.role}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="chat-role-select"
            className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
          >
            Role Profile
          </label>
          <select
            id="chat-role-select"
            value={rolePresetId}
            onChange={(e) => handleRoleChange(e.target.value)}
            className="w-full px-2.5 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100"
          >
            {CHAT_ROLE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="chat-sys-inst"
            className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
          >
            System Instruction
          </label>
          <textarea
            id="chat-sys-inst"
            rows={5}
            value={systemInstruction}
            onChange={(e) => setSystemInstruction(e.target.value)}
            className="w-full px-2.5 py-2 text-xs leading-relaxed bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200"
          />
        </div>

        <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
          <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={enableGoogleSearch}
              onChange={(e) => setEnableGoogleSearch(e.target.checked)}
              className="rounded border-slate-300 dark:border-slate-700 text-blue-600"
            />
            Enable live Google Search grounding
          </label>

          <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={attachActiveRun}
              disabled={!activeRun}
              onChange={(e) => setAttachActiveRun(e.target.checked)}
              className="rounded border-slate-300 dark:border-slate-700 text-blue-600 mt-0.5"
            />
            <span>
              Attach active search run context
              {activeRun && (
                <span className="block text-[11px] font-mono text-slate-500 truncate max-w-[220px]">
                  {activeRun.title}
                </span>
              )}
            </span>
          </label>
        </div>

        <button
          type="button"
          onClick={handleClear}
          className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-800 rounded bg-white dark:bg-slate-900"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Clear Thread
        </button>
      </aside>

      {/* Right: Scrollable Multi-Turn Conversation Thread */}
      <div className="flex flex-col min-h-0">
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center py-12 px-6">
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Multi-turn Gemini Research Chat
              </p>
              <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 max-w-md leading-relaxed">
                Ask Gemini to refine your search prompts, critique schema edge cases, audit citations from your active run, or reason deeply with <code className="font-mono">gemini-4-carbon</code>.
              </p>
            </div>
          ) : (
            messages.map((msg) => (
              <div
                key={msg.id}
                className={`max-w-3xl ${
                  msg.role === 'user' ? 'ml-auto' : 'mr-auto w-full'
                }`}
              >
                <div className="flex items-center gap-2 text-[11px] font-mono text-slate-400 dark:text-slate-500 mb-1">
                  <span className="font-medium text-slate-600 dark:text-slate-300">
                    {msg.role === 'user' ? 'You' : msg.model}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    {new Date(msg.createdAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>

                <div
                  className={`p-3.5 rounded-md border text-sm leading-relaxed whitespace-pre-wrap ${
                    msg.role === 'user'
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-blue-600 dark:border-blue-600'
                      : 'bg-slate-50/80 dark:bg-slate-900/60 text-slate-800 dark:text-slate-200 border-slate-200 dark:border-slate-800'
                  }`}
                >
                  {msg.role === 'model' ? (
                    <Aglc4LinkedText
                      text={msg.content}
                      sources={(() => {
                        const combined: Aglc4ContextSource[] = [];
                        const seen = new Set<string>();
                        const msgSources = msg.sources || [];
                        msgSources.forEach((s) => {
                          if (!s.uri || seen.has(s.uri)) return;
                          seen.add(s.uri);
                          let domain = s.title || s.uri;
                          try {
                            const host = new URL(s.uri).hostname.replace(/^www\./, '');
                            domain = host.includes('vertexaisearch.cloud.google.com')
                              ? (s.title || host).replace(/^www\./, '')
                              : host;
                          } catch {
                            // keep fallback
                          }
                          combined.push({
                            index: combined.length,
                            uri: s.uri,
                            title: s.title,
                            domain,
                          });
                        });
                        if (attachActiveRun && activeRun) {
                          for (const rs of activeRun.sources) {
                            if (!rs.uri || seen.has(rs.uri)) continue;
                            seen.add(rs.uri);
                            combined.push({
                              index: combined.length,
                              uri: rs.uri,
                              title: rs.title,
                              domain: rs.domain,
                              excerpt: rs.urlVerification?.excerpt,
                            });
                          }
                        }
                        return combined;
                      })()}
                    />
                  ) : (
                    msg.content
                  )}
                </div>

                {msg.executedQueries && msg.executedQueries.length > 0 && (
                  <p className="mt-1.5 text-[11px] font-mono text-slate-500">
                    Searched: {msg.executedQueries.join(' · ')}
                  </p>
                )}

                {msg.sources && msg.sources.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
                    {msg.sources
                      .filter((s) => isSafeExternalUrl(s.uri))
                      .slice(0, 6)
                      .map((s, idx) => (
                        <a
                          key={idx}
                          href={s.uri}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11px] font-mono text-blue-700 dark:text-blue-400 hover:underline inline-flex items-center gap-1"
                        >
                          {s.title}
                          <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                      ))}
                  </div>
                )}
              </div>
            ))
          )}

          {isSending && (
            <div className="max-w-3xl text-xs font-mono text-slate-500 dark:text-slate-400">
              {model} is responding...
            </div>
          )}

          {error && (
            <div className="p-3 border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 rounded text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          <div ref={bottomRef} />
        </div>

        {/* Chat Composer */}
        <form
          onSubmit={handleSend}
          className="p-4 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 flex items-end gap-2.5"
        >
          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder="Ask a follow-up question, refine a schema, or audit search findings (Enter to send)..."
            className="flex-1 px-3 py-2 text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 resize-none"
          />
          <button
            type="submit"
            disabled={isSending || !input.trim()}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded transition-colors whitespace-nowrap shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
            Send
          </button>
        </form>
      </div>
    </div>
  );
}
