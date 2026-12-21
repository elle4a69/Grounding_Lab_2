import React, { useMemo, useRef, useState } from 'react';
import {
  CornerDownRight,
  LogIn,
  LogOut,
  Moon,
  Plus,
  Search,
  Sun,
  Trash2,
  Upload,
} from 'lucide-react';
import type { SearchRunRecord } from '../types/search.ts';
import { useAuth } from '../contexts/AuthContext.tsx';

interface HistorySidebarProps {
  runs: SearchRunRecord[];
  activeRunId: string | null;
  onSelectRun: (runId: string) => void;
  onDeleteRun: (runId: string) => void;
  onNewRun: () => void;
  onImportJson: (runs: SearchRunRecord[]) => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

function formatShortTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function HistorySidebar({
  runs,
  activeRunId,
  onSelectRun,
  onDeleteRun,
  onNewRun,
  onImportJson,
  theme,
  onToggleTheme,
}: HistorySidebarProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { user, signInWithGoogle, logout, authError } = useAuth();

  const filteredRuns = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return runs;
    return runs.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.resolvedPrompt.toLowerCase().includes(q) ||
        r.config.model.toLowerCase().includes(q) ||
        r.executedQueries.some((eq) => eq.toLowerCase().includes(q))
    );
  }, [runs, searchTerm]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setImportError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.runs)
        ? parsed.runs
        : parsed?.id && parsed?.config
        ? [parsed]
        : null;
      if (!list) {
        setImportError('File must be a Grounding Lab export JSON.');
      } else {
        onImportJson(list as SearchRunRecord[]);
      }
    } catch {
      setImportError('Invalid JSON file.');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <aside className="w-64 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 flex flex-col h-full min-h-0">
      <div className="p-3 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Search History
          </h2>
          <button
            type="button"
            onClick={onNewRun}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-900 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            New
          </button>
        </div>

        <div className="relative flex items-center">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Filter runs or queries..."
            className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 dark:focus:border-blue-500"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800/70">
        {filteredRuns.length === 0 ? (
          <div className="p-4 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            {runs.length === 0
              ? 'No runs executed yet. Configure a search prompt and click Run Search to inspect live Gemini grounding.'
              : 'No runs match your filter.'}
          </div>
        ) : (
          filteredRuns.map((run) => {
            const isActive = run.id === activeRunId;
            const isChild = Boolean(run.parentRunId);
            return (
              <div
                key={run.id}
                onClick={() => onSelectRun(run.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') onSelectRun(run.id);
                }}
                className={`group px-3 py-2.5 cursor-pointer transition-colors ${
                  isActive
                    ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white'
                    : 'hover:bg-white/70 dark:hover:bg-slate-900/50 text-slate-700 dark:text-slate-300'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className={`min-w-0 flex items-start gap-1.5 ${isChild ? 'pl-2' : ''}`}>
                    {isChild && (
                      <CornerDownRight className="w-3 h-3 text-slate-400 shrink-0 mt-0.5" />
                    )}
                    <p
                      className={`text-xs leading-snug line-clamp-2 ${
                        isActive ? 'font-semibold text-blue-700 dark:text-blue-400' : 'font-medium'
                      }`}
                    >
                      {run.title}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="Delete run"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteRun(run.id);
                    }}
                    className="opacity-0 group-hover:opacity-100 p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-opacity shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="mt-1.5 flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate">
                  <span className="truncate">{run.config.model.replace('-preview-04-2026', '')}</span>
                  <span aria-hidden="true">·</span>
                  <span>{run.sources.length} src</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatShortTime(run.createdAt)}</span>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Sidebar Workspace Controls (Import, Theme, Account) */}
      <div className="p-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/60 space-y-2.5">
        {importError && (
          <p className="text-[11px] text-red-600 dark:text-red-400">{importError}</p>
        )}
        {authError && (
          <p className="text-[11px] text-red-600 dark:text-red-400">{authError}</p>
        )}

        <div className="flex items-center justify-between gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-800 rounded transition-colors whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
            Import JSON
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="Toggle color theme"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-800 rounded transition-colors whitespace-nowrap shrink-0"
          >
            {theme === 'dark' ? (
              <>
                <Sun className="w-3.5 h-3.5" />
                Light
              </>
            ) : (
              <>
                <Moon className="w-3.5 h-3.5" />
                Dark
              </>
            )}
          </button>
        </div>

        <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80">
          {user ? (
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-medium text-slate-800 dark:text-slate-200 truncate">
                  {user.displayName || user.email}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  Account synced
                </p>
              </div>
              <button
                type="button"
                onClick={logout}
                className="inline-flex items-center gap-1 px-2 py-1 text-xs text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign out
              </button>
            </div>
          ) : (
            <div className="space-y-1.5">
              <p className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">
                History auto-saved to database
              </p>
              <button
                type="button"
                onClick={signInWithGoogle}
                className="w-full inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded transition-colors whitespace-nowrap"
              >
                <LogIn className="w-3.5 h-3.5" />
                Sign in with Google (optional)
              </button>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
