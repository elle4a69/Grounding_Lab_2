import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { HistorySidebar } from './components/HistorySidebar.tsx';
import { RequestComposer } from './components/RequestComposer.tsx';
import { InspectorTab, ResponseWorkbench } from './components/ResponseWorkbench.tsx';
import { ToolSpecView } from './components/ToolSpecView.tsx';
import { CompareView } from './components/CompareView.tsx';
import { ChatView } from './components/ChatView.tsx';
import { VoiceLiveView } from './components/VoiceLiveView.tsx';
import { PlaybooksView } from './components/PlaybooksView.tsx';
import { LlmDocsView } from './components/LlmDocsView.tsx';
import { StandardsSuiteView } from './components/StandardsSuiteView.tsx';
import {
  createDefaultConfig,
  createStarterPlaybooks,
  migrateLegacyAusLawCustomApi,
} from './lib/defaults.ts';
import { useAuth } from './contexts/AuthContext.tsx';
import type {
  DeepResearchStepView,
  RecommendedSearchItem,
  SearchPlaybook,
  SearchRunConfig,
  SearchRunRecord,
} from './types/search.ts';

type AppView =
  | 'console'
  | 'playbooks'
  | 'tool-spec'
  | 'compare'
  | 'standards'
  | 'chat'
  | 'voice'
  | 'docs';

const LOCAL_RUNS_KEY = 'grounding_lab_runs_v1';
const LOCAL_PLAYBOOKS_KEY = 'grounding_lab_playbooks_v1';
const LOCAL_SEEDED_STARTERS_KEY = 'grounding_lab_seeded_starters_v1';
const LOCAL_THEME_KEY = 'grounding_lab_theme_v1';

function migratePlaybookRecord(playbook: SearchPlaybook): SearchPlaybook {
  const migratedCustomApi = migrateLegacyAusLawCustomApi(playbook?.config?.customApi);
  if (migratedCustomApi && migratedCustomApi !== playbook.config.customApi) {
    return {
      ...playbook,
      config: {
        ...playbook.config,
        customApi: migratedCustomApi,
      },
    };
  }
  return playbook;
}

function loadAndMergeStarterPlaybooks(): SearchPlaybook[] {
  const starters = createStarterPlaybooks();
  let savedPlaybooks: SearchPlaybook[] = [];
  let seededIds = new Set<string>();

  try {
    const saved = localStorage.getItem(LOCAL_PLAYBOOKS_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) savedPlaybooks = parsed.map(migratePlaybookRecord);
    }
    const seededRaw = localStorage.getItem(LOCAL_SEEDED_STARTERS_KEY);
    if (seededRaw) {
      const parsedSeeded = JSON.parse(seededRaw);
      if (Array.isArray(parsedSeeded)) {
        seededIds = new Set(parsedSeeded.map(String));
      }
    }
  } catch {
    // ignore storage read errors
  }

  if (savedPlaybooks.length === 0) {
    try {
      localStorage.setItem(
        LOCAL_SEEDED_STARTERS_KEY,
        JSON.stringify(starters.map((s) => s.id))
      );
    } catch {
      // ignore
    }
    return starters;
  }

  const existingIds = new Set(savedPlaybooks.map((p) => p.id));
  const newlyIntroduced = starters.filter(
    (starter) => !existingIds.has(starter.id) && !seededIds.has(starter.id)
  );

  if (newlyIntroduced.length > 0) {
    const updatedSeeded = new Set([...seededIds, ...starters.map((s) => s.id)]);
    try {
      localStorage.setItem(LOCAL_SEEDED_STARTERS_KEY, JSON.stringify(Array.from(updatedSeeded)));
    } catch {
      // ignore
    }
    return [...newlyIntroduced, ...savedPlaybooks];
  }

  return savedPlaybooks;
}

export default function App() {
  const { user, getAuthHeaders } = useAuth();

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const stored = localStorage.getItem(LOCAL_THEME_KEY);
      if (stored === 'dark' || stored === 'light') return stored;
    } catch {
      // ignore
    }
    return 'light';
  });

  const [activeView, setActiveView] = useState<AppView>('console');
  const [draftConfig, setDraftConfig] = useState<SearchRunConfig>(() => createDefaultConfig());
  const [runs, setRuns] = useState<SearchRunRecord[]>(() => {
    try {
      const saved = localStorage.getItem(LOCAL_RUNS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore
    }
    return [];
  });

  const [playbooks, setPlaybooks] = useState<SearchPlaybook[]>(() =>
    loadAndMergeStarterPlaybooks()
  );

  const [activeRunId, setActiveRunId] = useState<string | null>(() => runs[0]?.id ?? null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('llm-envelope');
  const [compareAId, setCompareAId] = useState<string | null>(null);
  const [compareBId, setCompareBId] = useState<string | null>(null);

  const [isRunning, setIsRunning] = useState(false);
  const [isBenchmarking, setIsBenchmarking] = useState(false);
  const [runningStatusText, setRunningStatusText] = useState('');
  const [liveDeepResearchSteps, setLiveDeepResearchSteps] = useState<DeepResearchStepView[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [executingFollowUpId, setExecutingFollowUpId] = useState<string | null>(null);
  const [verifyingSourceIndex, setVerifyingSourceIndex] = useState<number | null>(null);

  const pollTimerRef = useRef<number | null>(null);

  // Sync dark mode class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem(LOCAL_THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  // Persist local cache
  useEffect(() => {
    try {
      localStorage.setItem(LOCAL_RUNS_KEY, JSON.stringify(runs.slice(0, 60)));
    } catch {
      // ignore quota error
    }
  }, [runs]);

  useEffect(() => {
    try {
      localStorage.setItem(LOCAL_PLAYBOOKS_KEY, JSON.stringify(playbooks.slice(0, 60)));
    } catch {
      // ignore quota error
    }
  }, [playbooks]);

  // Load persisted runs & playbooks from PostgreSQL automatically (scoped to user if signed in, or default workspace)
  useEffect(() => {
    let cancelled = false;
    async function loadServerWorkspace() {
      try {
        const headers = await getAuthHeaders();
        const [runsResp, pbResp] = await Promise.all([
          fetch('/api/runs', { headers }),
          fetch('/api/playbooks', { headers }),
        ]);

        if (runsResp.ok) {
          const data = await runsResp.json();
          if (!cancelled && Array.isArray(data.runs) && data.runs.length > 0) {
            setRuns((prev) => {
              const mergedMap = new Map<string, SearchRunRecord>();
              for (const r of data.runs as SearchRunRecord[]) mergedMap.set(r.id, r);
              for (const r of prev) {
                if (!mergedMap.has(r.id)) mergedMap.set(r.id, r);
              }
              return Array.from(mergedMap.values()).sort(
                (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
              );
            });
          }
        }

        if (pbResp.ok) {
          const pbData = await pbResp.json();
          if (!cancelled && Array.isArray(pbData.playbooks) && pbData.playbooks.length > 0) {
            setPlaybooks((prev) => {
              const mergedMap = new Map<string, SearchPlaybook>();
              for (const p of pbData.playbooks as SearchPlaybook[]) {
                mergedMap.set(p.id, migratePlaybookRecord(p));
              }
              for (const p of prev) {
                if (!mergedMap.has(p.id)) mergedMap.set(p.id, migratePlaybookRecord(p));
              }
              return Array.from(mergedMap.values()).sort(
                (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
              );
            });
          }
        }
      } catch {
        // non-fatal
      }
    }
    loadServerWorkspace();
    return () => {
      cancelled = true;
    };
  }, [user, getAuthHeaders]);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current) window.clearTimeout(pollTimerRef.current);
    };
  }, []);

  const activeRun = useMemo(
    () => runs.find((r) => r.id === activeRunId) || null,
    [runs, activeRunId]
  );

  const prependRun = (record: SearchRunRecord) => {
    setRuns((prev) => [record, ...prev.filter((r) => r.id !== record.id)]);
    setActiveRunId(record.id);
  };

  const handleSelectRun = (runId: string) => {
    setActiveRunId(runId);
    const found = runs.find((r) => r.id === runId);
    if (found) {
      setDraftConfig(found.config);
      setActiveView('console');
      setErrorMessage(null);
    }
  };

  const handleDeleteRun = async (runId: string) => {
    setRuns((prev) => {
      const next = prev.filter((r) => r.id !== runId);
      if (activeRunId === runId) {
        setActiveRunId(next[0]?.id ?? null);
      }
      return next;
    });
    try {
      const headers = await getAuthHeaders();
      await fetch(`/api/runs/${encodeURIComponent(runId)}`, {
        method: 'DELETE',
        headers,
      });
    } catch {
      // ignore
    }
  };

  const handleNewRun = () => {
    setDraftConfig(createDefaultConfig());
    setActiveRunId(null);
    setErrorMessage(null);
    setActiveView('console');
  };

  const handleImportJson = async (importedRuns: SearchRunRecord[]) => {
    setRuns((prev) => {
      const map = new Map<string, SearchRunRecord>();
      for (const r of importedRuns) map.set(r.id, r);
      for (const r of prev) {
        if (!map.has(r.id)) map.set(r.id, r);
      }
      return Array.from(map.values()).sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
    });
    if (importedRuns[0]) {
      setActiveRunId(importedRuns[0].id);
      setDraftConfig(importedRuns[0].config);
    }
    const headers = await getAuthHeaders();
    for (const r of importedRuns.slice(0, 10)) {
      fetch('/api/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ run: r }),
      }).catch(() => {});
    }
  };

  const handleExportJson = () => {
    const payload = activeRun
      ? { exportedAt: new Date().toISOString(), activeRun, historyCount: runs.length, runs }
      : { exportedAt: new Date().toISOString(), runs };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeRun
      ? `grounding-lab_${activeRun.id}.json`
      : `grounding-lab_history_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRunSearch = async (configOverride?: SearchRunConfig) => {
    const activeCfg = configOverride || draftConfig;
    setErrorMessage(null);
    setLiveDeepResearchSteps([]);
    setIsRunning(true);

    try {
      const headers = await getAuthHeaders();

      if (activeCfg.model === 'deep-research-preview-04-2026') {
        setRunningStatusText('Launching Deep Research background agent...');
        const startResp = await fetch('/api/research/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ config: activeCfg }),
        });
        const startData = await startResp.json();
        if (!startResp.ok) {
          throw new Error(startData.error || 'Failed to start Deep Research agent.');
        }

        const interactionId = startData.interactionId as string;
        setRunningStatusText('Deep Research agent planning and searching web...');

        const poll = async (): Promise<void> => {
          const pollHeaders = await getAuthHeaders();
          const pollResp = await fetch(`/api/research/${encodeURIComponent(interactionId)}`, {
            headers: pollHeaders,
          });
          const pollData = await pollResp.json();
          if (!pollResp.ok) {
            throw new Error(pollData.error || 'Deep Research polling failed.');
          }
          if (Array.isArray(pollData.steps)) {
            setLiveDeepResearchSteps(pollData.steps);
          }
          if (pollData.status === 'completed' && pollData.run) {
            prependRun(pollData.run);
            setIsRunning(false);
            setRunningStatusText('');
            return;
          }
          await new Promise<void>((resolve) => {
            pollTimerRef.current = window.setTimeout(resolve, 4000);
          });
          return poll();
        };

        await poll();
        return;
      }

      setRunningStatusText(
        activeCfg.searchDepth === 'fanout'
          ? 'Running 3x fan-out grounded search and Stage 2 analysis...'
          : 'Executing grounded search and Stage 2 analysis...'
      );

      const resp = await fetch('/api/search/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ config: activeCfg }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Search execution failed.');
      }
      if (data.run) {
        prependRun(data.run as SearchRunRecord);
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Unexpected error executing search.');
    } finally {
      setIsRunning(false);
      setRunningStatusText('');
    }
  };

  const handleRunRepeatability = async () => {
    setErrorMessage(null);
    setIsBenchmarking(true);
    try {
      const headers = await getAuthHeaders();
      const singleConfig: SearchRunConfig = {
        ...draftConfig,
        model:
          draftConfig.model === 'deep-research-preview-04-2026'
            ? 'gemini-4-hydrogen'
            : draftConfig.model,
      };

      const respA = await fetch('/api/search/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ config: singleConfig }),
      });
      const dataA = await respA.json();
      if (!respA.ok) throw new Error(dataA.error || 'Benchmark run 1 failed.');

      const respB = await fetch('/api/search/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ config: singleConfig }),
      });
      const dataB = await respB.json();
      if (!respB.ok) throw new Error(dataB.error || 'Benchmark run 2 failed.');

      const runA: SearchRunRecord = dataA.run;
      const runB: SearchRunRecord = dataB.run;

      setRuns((prev) => [runB, runA, ...prev]);
      setActiveRunId(runB.id);
      setCompareAId(runA.id);
      setCompareBId(runB.id);
      setActiveView('compare');
    } catch (err: any) {
      setErrorMessage(err?.message || 'Repeatability check failed.');
    } finally {
      setIsBenchmarking(false);
    }
  };

  const handleExecuteFollowUp = async (item: RecommendedSearchItem) => {
    if (!activeRun) return;
    setExecutingFollowUpId(item.id);
    setErrorMessage(null);

    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/search/followup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          parentRunId: activeRun.id,
          baseConfig: activeRun.config,
          query: item.toolPayload.query || item.query,
          targetDomains: item.toolPayload.requiredDomains,
          depth: item.toolPayload.depth,
          recencyWindow: item.toolPayload.recencyWindow,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Follow-up execution failed.');
      }

      const childRun: SearchRunRecord = data.run;
      setRuns((prev) => {
        const updatedParent = prev.map((r) => {
          if (r.id !== activeRun.id) return r;
          return {
            ...r,
            recommendedSearches: r.recommendedSearches.map((rec) =>
              rec.id === item.id ? { ...rec, childRunId: childRun.id } : rec
            ),
          };
        });
        return [childRun, ...updatedParent];
      });
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to execute follow-up search.');
    } finally {
      setExecutingFollowUpId(null);
    }
  };

  const handleVerifyUrl = async (sourceIndex: number, claimText: string) => {
    if (!activeRun) return;
    const source = activeRun.sources[sourceIndex];
    if (!source) return;

    setVerifyingSourceIndex(sourceIndex);
    setErrorMessage(null);

    try {
      const resp = await fetch('/api/search/verify-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: source.uri,
          claimText,
          contextQuery: activeRun.resolvedPrompt,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'URL verification failed.');
      }

      const verification = data.verification;
      let updatedRunSnapshot: SearchRunRecord | null = null;

      setRuns((prev) =>
        prev.map((r) => {
          if (r.id !== activeRun.id) return r;
          const nextSources = r.sources.map((s) =>
            s.index === sourceIndex ? { ...s, urlVerification: verification } : s
          );
          const nextClaims = r.claimMappings.map((c) => {
            if (
              c.sourceIndices.includes(sourceIndex) &&
              verification.status === 'supported'
            ) {
              return { ...c, groundingStatus: 'url_verified' as const };
            }
            return c;
          });
          updatedRunSnapshot = {
            ...r,
            sources: nextSources,
            claimMappings: nextClaims,
            llmEnvelope: {
              ...r.llmEnvelope,
              verifiedClaims: nextClaims
                .filter((c) => !r.config.strictCitations || c.groundingStatus !== 'ungrounded')
                .slice(0, 30)
                .map((c) => ({
                  claim: c.claimText,
                  status: c.groundingStatus,
                  sources: c.sourceIndices.map((i) => i + 1),
                })),
            },
          };
          return updatedRunSnapshot;
        })
      );

      if (updatedRunSnapshot) {
        const headers = await getAuthHeaders();
        fetch('/api/runs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ run: updatedRunSnapshot }),
        }).catch(() => {});
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'URL Context verification failed.');
    } finally {
      setVerifyingSourceIndex(null);
    }
  };

  const handlePivotTermToPrompt = (newPrompt: string) => {
    setDraftConfig((prev) => ({
      ...prev,
      prompt: newPrompt,
      variables: {},
    }));
    setActiveView('console');
  };

  const handleSavePlaybook = async (pb: SearchPlaybook) => {
    setPlaybooks((prev) => [pb, ...prev.filter((item) => item.id !== pb.id)]);
    try {
      const headers = await getAuthHeaders();
      await fetch('/api/playbooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ playbook: pb }),
      });
    } catch {
      // non-fatal
    }
  };

  const handleDeletePlaybook = async (id: string) => {
    setPlaybooks((prev) => prev.filter((item) => item.id !== id));
    try {
      const headers = await getAuthHeaders();
      await fetch(`/api/playbooks/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers,
      });
    } catch {
      // non-fatal
    }
  };

  const handleSaveConsoleAsPlaybook = async () => {
    const now = new Date().toISOString();
    const pb: SearchPlaybook = {
      id: `pb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: draftConfig.toolName
        ? draftConfig.toolName.replace(/_/g, ' ')
        : 'Saved Search Preset',
      description:
        draftConfig.toolDescription ||
        'Saved from active Grounding Lab console configuration.',
      category: 'Technical',
      config: JSON.parse(JSON.stringify(draftConfig)),
      createdAt: now,
      updatedAt: now,
    };
    await handleSavePlaybook(pb);
    setActiveView('playbooks');
  };

  const handleLoadPlaybook = (config: SearchRunConfig, runImmediately = false) => {
    const cloned: SearchRunConfig = JSON.parse(JSON.stringify(config));
    setDraftConfig(cloned);
    setErrorMessage(null);
    setActiveView('console');
    if (runImmediately) {
      void handleRunSearch(cloned);
    }
  };

  const navItems: Array<{ id: AppView; label: string }> = [
    { id: 'console', label: 'Console' },
    { id: 'playbooks', label: 'Playbooks' },
    { id: 'tool-spec', label: 'Tool Spec' },
    { id: 'compare', label: 'Compare' },
    { id: 'standards', label: 'Standards' },
    { id: 'chat', label: 'Chat' },
    { id: 'voice', label: 'Voice' },
    { id: 'docs', label: 'Docs' },
  ];

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Strict 3-Zone Top Bar */}
      <header className="h-14 shrink-0 px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 flex items-center justify-between gap-8">
        {/* Zone 1: Single-line brand wordmark */}
        <button
          type="button"
          onClick={() => setActiveView('console')}
          className="font-display text-base font-bold tracking-tight text-slate-950 dark:text-white whitespace-nowrap shrink-0"
        >
          Grounding Lab
        </button>

        {/* Zone 2: 5 concise single-line text nav links */}
        <nav className="flex items-center gap-6 overflow-x-auto h-full">
          {navItems.map((item) => {
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveView(item.id)}
                className={`h-full inline-flex items-center text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'border-blue-600 text-slate-950 dark:border-blue-500 dark:text-white'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-950 dark:hover:text-slate-200'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="shrink-0 flex items-center gap-2">
          <button
            type="button"
            disabled={runs.length === 0}
            onClick={handleExportJson}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-700 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export JSON
          </button>
        </div>
      </header>

      {/* Main Workspace Canvas */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <HistorySidebar
          runs={runs}
          activeRunId={activeRunId}
          onSelectRun={handleSelectRun}
          onDeleteRun={handleDeleteRun}
          onNewRun={handleNewRun}
          onImportJson={handleImportJson}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        />

        <main className="flex-1 min-w-0 min-h-0 flex overflow-hidden">
          {activeView === 'console' && (
            <div className="flex-1 min-h-0 grid grid-cols-1 xl:grid-cols-[44%_56%] overflow-hidden">
              <RequestComposer
                config={draftConfig}
                onChange={setDraftConfig}
                onRunSearch={() => void handleRunSearch()}
                onRunRepeatability={handleRunRepeatability}
                onSaveAsPlaybook={handleSaveConsoleAsPlaybook}
                isRunning={isRunning}
                isBenchmarking={isBenchmarking}
              />
              <ResponseWorkbench
                run={activeRun}
                allRuns={runs}
                isRunning={isRunning}
                runningStatusText={runningStatusText}
                liveDeepResearchSteps={liveDeepResearchSteps}
                errorMessage={errorMessage}
                activeTab={inspectorTab}
                onTabChange={setInspectorTab}
                onExecuteFollowUp={handleExecuteFollowUp}
                executingFollowUpId={executingFollowUpId}
                onVerifyUrl={handleVerifyUrl}
                verifyingSourceIndex={verifyingSourceIndex}
                onPivotTermToPrompt={handlePivotTermToPrompt}
                onSelectRun={handleSelectRun}
              />
            </div>
          )}

          {activeView === 'playbooks' && (
            <PlaybooksView
              playbooks={playbooks}
              activeConsoleConfig={draftConfig}
              onSavePlaybook={handleSavePlaybook}
              onDeletePlaybook={handleDeletePlaybook}
              onLoadPlaybook={handleLoadPlaybook}
            />
          )}

          {activeView === 'tool-spec' && (
            <ToolSpecView
              config={draftConfig}
              onChangeConfig={setDraftConfig}
              getAuthHeaders={getAuthHeaders}
              onToolRunCompleted={(record) => {
                prependRun(record);
              }}
            />
          )}

          {activeView === 'compare' && (
            <CompareView
              runs={runs}
              compareAId={compareAId}
              compareBId={compareBId}
              onChangeCompareA={setCompareAId}
              onChangeCompareB={setCompareBId}
              onRunRepeatability={handleRunRepeatability}
              isBenchmarking={isBenchmarking}
            />
          )}

          {activeView === 'standards' && (
            <StandardsSuiteView
              activeConsoleConfig={draftConfig}
              getAuthHeaders={getAuthHeaders}
            />
          )}

          {activeView === 'chat' && <ChatView activeRun={activeRun} />}

          {activeView === 'voice' && <VoiceLiveView activeRun={activeRun} />}

          {activeView === 'docs' && (
            <LlmDocsView activeConfig={draftConfig} playbooks={playbooks} />
          )}
        </main>
      </div>
    </div>
  );
}
