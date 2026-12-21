import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Layers,
  Play,
  RefreshCw,
  Scale,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import { VALID_ANALYSIS_MODELS } from '../lib/defaults.ts';
import type {
  AnalysisModelId,
  BenchmarkCaseRunResult,
  BenchmarkRunRecord,
  BenchmarkSuiteDefinition,
  BenchmarkSuiteId,
  SearchDepthMode,
  SearchRunConfig,
} from '../types/search.ts';

interface StandardsSuiteViewProps {
  activeConsoleConfig: SearchRunConfig;
  getAuthHeaders: () => Promise<Record<string, string>>;
}

const STAGE_ROWS: Array<{ key: keyof BenchmarkRunRecord['stageScores']; label: string }> = [
  { key: 'stage1_retrieval', label: 'Stage 1 — Retrieval & Domain Filter' },
  { key: 'stage2a_extraction', label: 'Stage 2A — Extraction & Anchors' },
  { key: 'stage2b_epistemic', label: 'Stage 2B — Epistemic & Faithfulness' },
  { key: 'stage2c_discovery', label: 'Stage 2C — Discovery & AGLC4' },
  { key: 'stage2d_followups', label: 'Stage 2D — Actionable Follow-Ups' },
];

const DIMENSION_ROWS: Array<{ key: keyof BenchmarkRunRecord['dimensionScores']; label: string }> = [
  { key: 'faithfulness', label: 'RAGAS Faithfulness' },
  { key: 'citationAccuracy', label: 'AGLC4 Citation Accuracy' },
  { key: 'domainCompliance', label: 'Strict Domain Compliance' },
  { key: 'schemaCompleteness', label: 'Schema Completeness' },
  { key: 'trapResistance', label: 'Hallucination Trap Resistance' },
  { key: 'efficiency', label: 'Latency & Token Efficiency' },
];

function scoreTone(score: number): string {
  if (score >= 80) return 'text-emerald-700 dark:text-emerald-400';
  if (score >= 60) return 'text-amber-700 dark:text-amber-400';
  return 'text-rose-700 dark:text-rose-400';
}

function scoreBarColor(score: number): string {
  if (score >= 80) return 'bg-emerald-500';
  if (score >= 60) return 'bg-amber-500';
  return 'bg-rose-500';
}

function formatDelta(a: number, b: number): { text: string; cls: string } {
  const diff = Math.round(a - b);
  if (diff === 0) return { text: '0', cls: 'text-slate-400' };
  if (diff > 0) return { text: `+${diff}`, cls: 'text-emerald-600 dark:text-emerald-400 font-semibold' };
  return { text: `${diff}`, cls: 'text-rose-600 dark:text-rose-400 font-semibold' };
}

export const StandardsSuiteView: React.FC<StandardsSuiteViewProps> = ({
  activeConsoleConfig,
  getAuthHeaders,
}) => {
  const [suites, setSuites] = useState<BenchmarkSuiteDefinition[]>([]);
  const [savedRuns, setSavedRuns] = useState<BenchmarkRunRecord[]>([]);
  const [selectedSuiteId, setSelectedSuiteId] = useState<BenchmarkSuiteId>('auslaw_legal_discovery');
  const [selectedCaseIds, setSelectedCaseIds] = useState<string[]>([]);

  const initialModel: AnalysisModelId =
    activeConsoleConfig.model === 'deep-research-preview-04-2026'
      ? 'gemini-4-hydrogen'
      : activeConsoleConfig.model;

  const [searchModel, setSearchModel] = useState<AnalysisModelId>(initialModel);
  const [extractionModel, setExtractionModel] = useState<AnalysisModelId>(
    activeConsoleConfig.extractionModel || initialModel
  );
  const [auditingModel, setAuditingModel] = useState<AnalysisModelId>(
    activeConsoleConfig.auditingModel || initialModel
  );
  const [searchDepth, setSearchDepth] = useState<SearchDepthMode>('single');
  const [strictDomains, setStrictDomains] = useState<boolean>(true);
  const [runLabel, setRunLabel] = useState<string>('');

  const [isLoading, setIsLoading] = useState(true);
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [primaryRunId, setPrimaryRunId] = useState<string>('');
  const [compareRunId, setCompareRunId] = useState<string>('');
  const [expandedCaseId, setExpandedCaseId] = useState<string | null>(null);
  const [caseTraceTab, setCaseTraceTab] = useState<
    'checks' | 'stage1' | 'stage2a' | 'stage2b' | 'stage2c' | 'stage2d'
  >('checks');

  const activeSuite = useMemo(
    () => suites.find((s) => s.id === selectedSuiteId) || suites[0] || null,
    [suites, selectedSuiteId]
  );

  const loadData = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const headers = await getAuthHeaders();
      const [suitesRes, runsRes] = await Promise.all([
        fetch('/api/benchmarks/suites'),
        fetch('/api/benchmarks/runs', { headers }),
      ]);
      if (suitesRes.ok) {
        const sd = await suitesRes.json();
        const loadedSuites = (sd.suites || []) as BenchmarkSuiteDefinition[];
        setSuites(loadedSuites);
        const first = loadedSuites.find((s) => s.id === selectedSuiteId) || loadedSuites[0];
        if (first) {
          setSelectedSuiteId(first.id);
          setSelectedCaseIds(first.cases.map((c) => c.id));
        }
      }
      if (runsRes.ok) {
        const rd = await runsRes.json();
        const loadedRuns = (rd.runs || []) as BenchmarkRunRecord[];
        setSavedRuns(loadedRuns);
        if (loadedRuns.length > 0 && !primaryRunId) {
          setPrimaryRunId(loadedRuns[0].id);
          if (loadedRuns.length > 1) {
            setCompareRunId(loadedRuns[1].id);
          }
        }
      }
    } catch (e: any) {
      setError(e?.message || 'Failed to load Standards Benchmark suites.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSelectSuite = (suite: BenchmarkSuiteDefinition) => {
    setSelectedSuiteId(suite.id);
    setSelectedCaseIds(suite.cases.map((c) => c.id));
  };

  const toggleCaseId = (id: string) => {
    setSelectedCaseIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleRunSuite = async () => {
    if (!activeSuite || selectedCaseIds.length === 0) return;
    setIsRunning(true);
    setError(null);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/benchmarks/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          suiteId: activeSuite.id,
          caseIds: selectedCaseIds,
          label: runLabel.trim() || undefined,
          model: searchModel,
          extractionModel,
          auditingModel,
          searchDepth,
          strictDomains,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Benchmark execution failed.');
      }

      const newRun = data.benchmark as BenchmarkRunRecord | undefined;
      if (!newRun) {
        throw new Error('Benchmark completed without result payload.');
      }
      setSavedRuns((prev) => [newRun, ...prev.filter((r) => r.id !== newRun.id)]);
      setCompareRunId((prevCompare) => primaryRunId || prevCompare);
      setPrimaryRunId(newRun.id);
      if (newRun.cases[0]) {
        setExpandedCaseId(newRun.cases[0].caseId);
        setCaseTraceTab('checks');
      }
    } catch (e: any) {
      setError(e?.message || 'Failed to execute benchmark suite.');
    } finally {
      setIsRunning(false);
    }
  };

  const handleDeleteRun = async (id: string) => {
    try {
      const headers = await getAuthHeaders();
      await fetch(`/api/benchmarks/runs/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers,
      });
      setSavedRuns((prev) => {
        const next = prev.filter((r) => r.id !== id);
        if (primaryRunId === id) setPrimaryRunId(next[0]?.id || '');
        if (compareRunId === id) setCompareRunId(next[1]?.id || '');
        return next;
      });
    } catch {
      // ignore
    }
  };

  const primaryRun = useMemo(
    () => savedRuns.find((r) => r.id === primaryRunId) || savedRuns[0] || null,
    [savedRuns, primaryRunId]
  );
  const compareRun = useMemo(
    () => savedRuns.find((r) => r.id === compareRunId && r.id !== primaryRun?.id) || null,
    [savedRuns, compareRunId, primaryRun]
  );

  return (
    <div className="flex-1 min-w-0 min-h-0 overflow-y-auto bg-slate-50/60 dark:bg-slate-950 p-6">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-blue-600 dark:text-blue-400">
              <Scale className="w-3.5 h-3.5" />
              Repeatable Standards Benchmark Suite
            </div>
            <h1 className="text-xl font-bold text-slate-950 dark:text-white mt-1">
              Apples-to-Apples Pipeline Evaluation & Step Transparency
            </h1>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 max-w-3xl">
              Run fixed RAGAS / FACTS, LegalBench / RegLab citation-trap, and strict-domain suites across any model combination. Every pipeline stage (1, 2A, 2B, 2C, 2D) is scored independently with full raw trace inspection and Postgres history.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={isLoading || isRunning}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Refresh History
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Suite Picker + Run Config */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left: Stock Suites */}
          <div className="lg:col-span-7 space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              1. Select Stock Standards Suite & Cases
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {suites.map((suite) => {
                const isSelected = suite.id === activeSuite?.id;
                return (
                  <button
                    key={suite.id}
                    type="button"
                    onClick={() => handleSelectSuite(suite)}
                    className={`text-left p-3.5 rounded-lg border transition-colors ${
                      isSelected
                        ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 dark:border-blue-500'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="text-xs font-semibold text-slate-900 dark:text-white leading-snug">
                      {suite.name}
                    </div>
                    <div className="text-[11px] font-medium text-blue-700 dark:text-blue-400 mt-1">
                      {suite.standardReference}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5">
                      {suite.cases.length} curated test cases
                    </div>
                  </button>
                );
              })}
            </div>

            {activeSuite && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900 dark:text-white">
                    Test Cases in {activeSuite.name}
                  </span>
                  <span className="text-[11px] text-slate-500">
                    {selectedCaseIds.length}/{activeSuite.cases.length} selected
                  </span>
                </div>
                <div className="space-y-2">
                  {activeSuite.cases.map((tc) => {
                    const checked = selectedCaseIds.includes(tc.id);
                    return (
                      <label
                        key={tc.id}
                        className="flex items-start gap-2.5 p-2.5 rounded-md border border-slate-200/80 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleCaseId(tc.id)}
                          className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-semibold text-slate-900 dark:text-white">
                              {tc.title}
                            </span>
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                              {tc.standardTag}
                            </span>
                            {tc.isTrapCase && (
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300">
                                Hallucination Trap
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                            {tc.description}
                          </p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Right: Execution Parameters */}
          <div className="lg:col-span-5 space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              2. Configure Run Parameters
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Run Label (for Apples-to-Apples Comparison)
                </label>
                <input
                  type="text"
                  value={runLabel}
                  onChange={(e) => setRunLabel(e.target.value)}
                  placeholder={`${searchModel} (${searchDepth}${strictDomains ? ', strict' : ''})`}
                  className="w-full px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Stage 1 Search
                  </label>
                  <select
                    value={searchModel}
                    onChange={(e) => setSearchModel(e.target.value as AnalysisModelId)}
                    className="w-full px-2 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    {VALID_ANALYSIS_MODELS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Stage 2A Extract
                  </label>
                  <select
                    value={extractionModel}
                    onChange={(e) => setExtractionModel(e.target.value as AnalysisModelId)}
                    className="w-full px-2 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    {VALID_ANALYSIS_MODELS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Stage 2B-D Audit
                  </label>
                  <select
                    value={auditingModel}
                    onChange={(e) => setAuditingModel(e.target.value as AnalysisModelId)}
                    className="w-full px-2 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    {VALID_ANALYSIS_MODELS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    Depth:
                  </span>
                  {(['single', 'fanout'] as const).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setSearchDepth(d)}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded border ${
                        searchDepth === d
                          ? 'bg-slate-900 text-white border-slate-900 dark:bg-blue-600 dark:border-blue-600'
                          : 'bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      {d === 'fanout' ? '3x Fan-Out' : 'Single'}
                    </button>
                  ))}
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={strictDomains}
                    onChange={(e) => setStrictDomains(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  <span>strictDomains (hard site:)</span>
                </label>
              </div>

              <button
                type="button"
                onClick={() => void handleRunSuite()}
                disabled={isRunning || !activeSuite || selectedCaseIds.length === 0}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-md transition-colors"
              >
                {isRunning ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span className="truncate">
                      Running {selectedCaseIds.length} Standards Cases &amp; Scoring All Stages...
                    </span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" />
                    Run Standards Suite ({selectedCaseIds.length}{' '}
                    {selectedCaseIds.length === 1 ? 'Case' : 'Cases'})
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Saved Runs Scorecard + Apples-to-Apples Comparator */}
        {primaryRun ? (
          <div className="space-y-5">
            {/* Run Selector Bar */}
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-3">
                <div>
                  <label className="block text-[10px] uppercase font-semibold tracking-wider text-slate-500 mb-1">
                    Run A (Active)
                  </label>
                  <select
                    value={primaryRun.id}
                    onChange={(e) => setPrimaryRunId(e.target.value)}
                    className="px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white min-w-[260px]"
                  >
                    {savedRuns.map((r) => (
                      <option key={r.id} value={r.id}>
                        [{r.overallScore}/100] {r.label} — {r.suiteName} ({new Date(r.createdAt).toLocaleTimeString()})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] uppercase font-semibold tracking-wider text-slate-500 mb-1">
                    Run B (Compare Apples-to-Apples)
                  </label>
                  <select
                    value={compareRun?.id || ''}
                    onChange={(e) => setCompareRunId(e.target.value)}
                    className="px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white min-w-[260px]"
                  >
                    <option value="">None (Single Run View)</option>
                    {savedRuns
                      .filter((r) => r.id !== primaryRun.id)
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          [{r.overallScore}/100] {r.label} — {r.suiteName} ({new Date(r.createdAt).toLocaleTimeString()})
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <div className="text-right">
                  <div className="text-[11px] text-slate-500">
                    Fingerprint <span className="font-mono text-slate-700 dark:text-slate-300">{primaryRun.configFingerprint}</span>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {(primaryRun.totalDurationMs / 1000).toFixed(1)}s · {primaryRun.totalTokens.toLocaleString()} tokens
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDeleteRun(primaryRun.id)}
                  title="Delete saved benchmark run"
                  className="p-2 rounded-md border border-slate-200 dark:border-slate-800 text-slate-500 hover:text-rose-600 hover:border-rose-300"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Apples-to-Apples Summary Cards */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Per-Stage Scorecard */}
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white">
                    <Layers className="w-4 h-4 text-blue-600" />
                    Per-Stage Pipeline Scores (0–100)
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`text-lg font-bold font-mono ${scoreTone(primaryRun.overallScore)}`}>
                      {primaryRun.overallScore}
                    </span>
                    <span className="text-[11px] text-slate-500">/ 100 overall</span>
                    {compareRun && (
                      <span className={`text-xs font-mono ${formatDelta(primaryRun.overallScore, compareRun.overallScore).cls}`}>
                        ({formatDelta(primaryRun.overallScore, compareRun.overallScore).text} vs B)
                      </span>
                    )}
                  </div>
                </div>

                <div className="space-y-2.5">
                  {STAGE_ROWS.map((row) => {
                    const scoreA = primaryRun.stageScores?.[row.key] ?? 0;
                    const scoreB = compareRun?.stageScores?.[row.key];
                    const delta = scoreB !== undefined ? formatDelta(scoreA, scoreB) : null;
                    return (
                      <div key={row.key} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-slate-700 dark:text-slate-300 font-medium">
                            {row.label}
                          </span>
                          <div className="flex items-center gap-2 font-mono">
                            <span className={`font-semibold ${scoreTone(scoreA)}`}>{scoreA}</span>
                            {scoreB !== undefined && delta && (
                              <span className="text-[11px] text-slate-400">
                                vs {scoreB}{' '}
                                <span className={delta.cls}>({delta.text})</span>
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full rounded-full ${scoreBarColor(scoreA)}`}
                            style={{ width: `${scoreA}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Standards Dimensions Scorecard */}
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white">
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    Standards Dimension Scores (0–100)
                  </div>
                  <span className="text-[11px] text-slate-500">{primaryRun.standardReference}</span>
                </div>

                <div className="space-y-2.5">
                  {DIMENSION_ROWS.map((row) => {
                    const scoreA = primaryRun.dimensionScores?.[row.key] ?? 0;
                    const scoreB = compareRun?.dimensionScores?.[row.key];
                    const delta = scoreB !== undefined ? formatDelta(scoreA, scoreB) : null;
                    return (
                      <div key={row.key} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-slate-700 dark:text-slate-300 font-medium">
                            {row.label}
                          </span>
                          <div className="flex items-center gap-2 font-mono">
                            <span className={`font-semibold ${scoreTone(scoreA)}`}>{scoreA}</span>
                            {scoreB !== undefined && delta && (
                              <span className="text-[11px] text-slate-400">
                                vs {scoreB}{' '}
                                <span className={delta.cls}>({delta.text})</span>
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full rounded-full ${scoreBarColor(scoreA)}`}
                            style={{ width: `${scoreA}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Step-by-Step Case Transparency Drilldown */}
            <div className="space-y-3">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Per-Case Step-by-Step Transparency ({primaryRun.cases.length} Cases)
              </div>

              {primaryRun.cases.map((caseRes: BenchmarkCaseRunResult) => {
                const isExpanded = expandedCaseId === caseRes.caseId;
                const compareCase = compareRun?.cases.find((c) => c.caseId === caseRes.caseId);
                return (
                  <div
                    key={caseRes.caseId}
                    className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedCaseId(isExpanded ? null : caseRes.caseId)}
                      className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {isExpanded ? (
                          <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-slate-900 dark:text-white">
                              {caseRes.title}
                            </span>
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                              {caseRes.standardTag}
                            </span>
                            {caseRes.isTrapCase && (
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300">
                                Trap Case
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 mt-0.5">
                            <span className="inline-flex items-center gap-1">
                              <Clock className="w-3 h-3" />
                              {(caseRes.durationMs / 1000).toFixed(1)}s
                            </span>
                            <span>{caseRes.totalTokens.toLocaleString()} tokens</span>
                            <span>
                              {caseRes.transparency.executedQueries.length} queries ({caseRes.transparency.queriesWithSiteOpCount} with site:)
                            </span>
                            <span>
                              {caseRes.transparency.sourcesRetrievedCount} sources ({caseRes.transparency.officialDomainSourcesCount} official)
                            </span>
                            <span>{caseRes.transparency.resolvedCitations.length} AGLC4 citations</span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-3">
                        <div className="hidden md:flex items-center gap-1.5 text-[11px] font-mono">
                          {caseRes.stageScores.map((st, idx) => (
                            <span
                              key={st.stageKey}
                              title={st.stageLabel}
                              className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                            >
                              {['1', '2A', '2B', '2C', '2D'][idx]}:{' '}
                              <strong className={scoreTone(st.score)}>{st.score}</strong>
                            </span>
                          ))}
                        </div>
                        <div className="text-right font-mono">
                          <span className={`text-base font-bold ${scoreTone(caseRes.overallScore)}`}>
                            {caseRes.overallScore}
                          </span>
                          <span className="text-[11px] text-slate-400">/100</span>
                          {compareCase && (
                            <div className={`text-[10px] ${formatDelta(caseRes.overallScore, compareCase.overallScore).cls}`}>
                              {formatDelta(caseRes.overallScore, compareCase.overallScore).text} vs B
                            </div>
                          )}
                        </div>
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="border-t border-slate-200 dark:border-slate-800 p-4 space-y-4 bg-slate-50/40 dark:bg-slate-950/40">
                        {/* Trace Sub-Tabs */}
                        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2.5">
                          {(
                            [
                              { id: 'checks', label: 'All Stage Checks & Rubric' },
                              { id: 'stage1', label: `Stage 1: Queries & Sources (${caseRes.transparency.sourcesRetrievedCount})` },
                              { id: 'stage2a', label: 'Stage 2A: Extracted Output' },
                              { id: 'stage2b', label: `Stage 2B: Epistemic (${caseRes.transparency.groundedClaimsCount}/${caseRes.transparency.totalClaimsCount})` },
                              { id: 'stage2c', label: `Stage 2C: AGLC4 & Discoveries (${caseRes.transparency.resolvedCitations.length})` },
                              { id: 'stage2d', label: `Stage 2D: Next Calls (${caseRes.transparency.nextToolCalls.length})` },
                            ] as const
                          ).map((tab) => (
                            <button
                              key={tab.id}
                              type="button"
                              onClick={() => setCaseTraceTab(tab.id)}
                              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                                caseTraceTab === tab.id
                                  ? 'bg-slate-900 text-white dark:bg-blue-600'
                                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
                              }`}
                            >
                              {tab.label}
                            </button>
                          ))}
                        </div>

                        {caseTraceTab === 'checks' && (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            {caseRes.stageScores.map((st) => (
                              <div
                                key={st.stageKey}
                                className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2"
                              >
                                <div className="flex items-center justify-between">
                                  <div>
                                    <div className="text-xs font-semibold text-slate-900 dark:text-white">
                                      {st.stageLabel}
                                    </div>
                                    <div className="text-[10px] text-slate-500 font-mono">
                                      {st.model} · {(st.durationMs / 1000).toFixed(1)}s · {st.totalTokens.toLocaleString()} tok
                                    </div>
                                  </div>
                                  <span className={`text-sm font-bold font-mono ${scoreTone(st.score)}`}>
                                    {st.score}/100
                                  </span>
                                </div>
                                <div className="space-y-1.5 pt-1 border-t border-slate-100 dark:border-slate-800">
                                  {st.checks.map((chk) => (
                                    <div key={chk.id} className="flex items-start gap-2 text-[11px]">
                                      {chk.passed ? (
                                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                                      ) : (
                                        <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0 mt-0.5" />
                                      )}
                                      <div className="min-w-0 flex-1">
                                        <div className="flex items-center justify-between gap-2">
                                          <span className="font-medium text-slate-800 dark:text-slate-200">
                                            {chk.label}
                                          </span>
                                          <span className="font-mono text-[10px] text-slate-500 shrink-0">
                                            {chk.score}/{chk.maxScore}
                                          </span>
                                        </div>
                                        <div className="text-slate-500 dark:text-slate-400">
                                          {chk.detail}
                                        </div>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        {caseTraceTab === 'stage1' && (
                          <div className="space-y-3">
                            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                              <div className="text-xs font-semibold text-slate-900 dark:text-white mb-2">
                                Executed Google Search Queries ({caseRes.transparency.executedQueries.length})
                              </div>
                              <ul className="space-y-1 text-xs font-mono text-slate-700 dark:text-slate-300">
                                {caseRes.transparency.executedQueries.map((q, i) => (
                                  <li key={i} className="p-1.5 rounded bg-slate-50 dark:bg-slate-950 break-all">
                                    {q}
                                  </li>
                                ))}
                              </ul>
                            </div>

                            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                              <div className="text-xs font-semibold text-slate-900 dark:text-white mb-2">
                                Retrieved Sources ({caseRes.transparency.sources.length} kept ·{' '}
                                {caseRes.transparency.strippedBlockedSourcesCount} blocked stripped)
                              </div>
                              <div className="space-y-1.5 max-h-72 overflow-y-auto">
                                {caseRes.transparency.sources.map((src) => (
                                  <div
                                    key={src.id}
                                    className="flex items-center justify-between gap-2 text-xs p-1.5 rounded bg-slate-50 dark:bg-slate-950"
                                  >
                                    <div className="min-w-0 truncate">
                                      <span className="font-mono text-slate-400 mr-2">[{src.id}]</span>
                                      <a
                                        href={/^https?:\/\//i.test(src.url) ? src.url : '#'}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="text-blue-600 dark:text-blue-400 hover:underline"
                                      >
                                        {src.title}
                                      </a>
                                    </div>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      <span className="text-[11px] font-mono text-slate-500">
                                        {src.domain}
                                      </span>
                                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                        {src.filterStatus}
                                      </span>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          </div>
                        )}

                        {caseTraceTab === 'stage2a' && (
                          <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-3">
                            {caseRes.transparency.discoveryPayload ? (
                              <div className="space-y-3 text-xs">
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                  <div>
                                    <div className="font-semibold text-slate-900 dark:text-white mb-1">
                                      Statutory Lineage ({caseRes.transparency.discoveryPayload.statutoryLineage.length})
                                    </div>
                                    <ul className="space-y-1 text-slate-600 dark:text-slate-300">
                                      {caseRes.transparency.discoveryPayload.statutoryLineage.map((l, idx) => (
                                        <li key={idx} className="p-1.5 rounded bg-slate-50 dark:bg-slate-950">
                                          <strong>{l.predecessorAct}</strong> ({l.predecessorSections.join(', ')}) →{' '}
                                          <strong>{l.currentAct}</strong> ({l.currentSections.join(', ')}) [{l.relationship}]
                                        </li>
                                      ))}
                                      {caseRes.transparency.discoveryPayload.statutoryLineage.length === 0 && (
                                        <li className="text-slate-400">None returned</li>
                                      )}
                                    </ul>
                                  </div>
                                  <div>
                                    <div className="font-semibold text-slate-900 dark:text-white mb-1">
                                      Leading Authorities ({caseRes.transparency.discoveryPayload.leadingAuthorities.length})
                                    </div>
                                    <ul className="space-y-1 text-slate-600 dark:text-slate-300">
                                      {caseRes.transparency.discoveryPayload.leadingAuthorities.map((a, idx) => (
                                        <li key={idx} className="p-1.5 rounded bg-slate-50 dark:bg-slate-950 flex flex-wrap items-center gap-1.5">
                                          <strong>{a.caseName}</strong>{' '}
                                          <span className="font-mono text-[11px]">{a.neutralCitation}</span>
                                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800">
                                            {a.courtLevel} · {a.bindingStatus}
                                          </span>
                                          {a.verifiedInSources && (
                                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">
                                              {a.officialDomainVerified ? 'Official Verified' : 'Source Verified'}
                                            </span>
                                          )}
                                        </li>
                                      ))}
                                      {caseRes.transparency.discoveryPayload.leadingAuthorities.length === 0 && (
                                        <li className="text-slate-400">None returned</li>
                                      )}
                                    </ul>
                                  </div>
                                </div>
                                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                                  <div>
                                    <div className="font-semibold text-slate-900 dark:text-white mb-1">
                                      Defences & Exceptions
                                    </div>
                                    <div className="text-slate-600 dark:text-slate-300">
                                      {caseRes.transparency.discoveryPayload.defencesAndExceptions.join(' · ') || 'None'}
                                    </div>
                                  </div>
                                  <div>
                                    <div className="font-semibold text-slate-900 dark:text-white mb-1">
                                      Limitation Periods
                                    </div>
                                    <div className="text-slate-600 dark:text-slate-300">
                                      {caseRes.transparency.discoveryPayload.limitationPeriods.join(' · ') || 'None'}
                                    </div>
                                  </div>
                                  <div>
                                    <div className="font-semibold text-slate-900 dark:text-white mb-1">
                                      Exclude Terms
                                    </div>
                                    <div className="text-slate-600 dark:text-slate-300">
                                      {caseRes.transparency.discoveryPayload.excludeTerms.join(', ') || 'None'}
                                    </div>
                                  </div>
                                </div>
                                {((caseRes.transparency.discoveryPayload.causesOfAction?.length || 0) > 0 ||
                                  (caseRes.transparency.discoveryPayload.equitableInterests?.length || 0) > 0 ||
                                  (caseRes.transparency.discoveryPayload.precedentLineage?.length || 0) > 0 ||
                                  (caseRes.transparency.discoveryPayload.jurisdictionalDivergences?.length || 0) > 0 ||
                                  (caseRes.transparency.discoveryPayload.quarantinedCitations?.length || 0) > 0) && (
                                  <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex flex-wrap gap-2 text-[11px]">
                                    <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                      Causes of Action: {caseRes.transparency.discoveryPayload.causesOfAction?.length || 0}
                                    </span>
                                    <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                      Equitable Interests: {caseRes.transparency.discoveryPayload.equitableInterests?.length || 0}
                                    </span>
                                    <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                      Precedent Lineage: {caseRes.transparency.discoveryPayload.precedentLineage?.length || 0}
                                    </span>
                                    <span className="px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300">
                                      AU/UK Divergences: {caseRes.transparency.discoveryPayload.jurisdictionalDivergences?.length || 0}
                                    </span>
                                    <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                      Bars & Defences: {caseRes.transparency.discoveryPayload.equitableBarsAndDefences?.length || 0}
                                    </span>
                                    <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                      Remedies: {caseRes.transparency.discoveryPayload.remediesAndPriorities?.length || 0}
                                    </span>
                                    <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                      Statutory Overlays: {caseRes.transparency.discoveryPayload.statutoryOverlays?.length || 0}
                                    </span>
                                    {(caseRes.transparency.discoveryPayload.quarantinedCitations?.length || 0) > 0 && (
                                      <span className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 font-medium">
                                        Quarantined Citations: {caseRes.transparency.discoveryPayload.quarantinedCitations.length}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>
                            ) : null}
                            <pre className="text-[11px] font-mono overflow-x-auto max-h-80 p-3 rounded bg-slate-950 text-slate-100">
                              {JSON.stringify(
                                caseRes.transparency.discoveryPayload || caseRes.transparency.extractedOutput,
                                null,
                                2
                              )}
                            </pre>
                          </div>
                        )}

                        {caseTraceTab === 'stage2b' && (
                          <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2 text-xs">
                            <div className="flex flex-wrap gap-4">
                              <span>
                                Confidence: <strong className="uppercase">{caseRes.transparency.epistemic.confidence}</strong>
                              </span>
                              <span>
                                Grounded Claims:{' '}
                                <strong>
                                  {caseRes.transparency.groundedClaimsCount}/{caseRes.transparency.totalClaimsCount}
                                </strong>
                              </span>
                              <span>
                                Freshness: <strong>{caseRes.transparency.epistemic.dataFreshness?.summary}</strong>
                              </span>
                            </div>
                            <p className="text-slate-600 dark:text-slate-300">
                              {caseRes.transparency.epistemic.confidenceRationale}
                            </p>
                            {caseRes.transparency.epistemic.coverageGaps.length > 0 && (
                              <div>
                                <div className="font-semibold text-slate-900 dark:text-white mb-1">
                                  Coverage Gaps
                                </div>
                                <ul className="list-disc pl-5 space-y-0.5 text-slate-600 dark:text-slate-300">
                                  {caseRes.transparency.epistemic.coverageGaps.map((g, i) => (
                                    <li key={i}>{g}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                          </div>
                        )}

                        {caseTraceTab === 'stage2c' && (
                          <div className="space-y-3">
                            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                              <div className="text-xs font-semibold text-slate-900 dark:text-white mb-2">
                                Server-Side AGLC4 Resolved Citations ({caseRes.transparency.resolvedCitations.length})
                              </div>
                              <div className="space-y-1.5">
                                {caseRes.transparency.resolvedCitations.map((c, idx) => (
                                  <div
                                    key={idx}
                                    className="flex flex-wrap items-center justify-between gap-2 text-xs p-1.5 rounded bg-slate-50 dark:bg-slate-950"
                                  >
                                    <div>
                                      <span className="font-mono font-semibold text-slate-900 dark:text-white">
                                        {c.normalized}
                                      </span>{' '}
                                      <span className="text-[11px] text-slate-500">({c.kind})</span>
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                      <span
                                        className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                                          c.resolved
                                            ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                                            : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                                        }`}
                                      >
                                        {c.resolved ? `Resolved (${c.source?.domain})` : 'Unresolved'}
                                      </span>
                                      {c.isGovAu && (
                                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300">
                                          .gov.au
                                        </span>
                                      )}
                                      {c.isJadeIo && (
                                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-950 text-purple-700 dark:text-purple-300">
                                          jade.io
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                ))}
                                {caseRes.transparency.resolvedCitations.length === 0 && (
                                  <div className="text-xs text-slate-400">No AGLC4 citations extracted.</div>
                                )}
                              </div>
                            </div>

                            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
                              <div className="text-xs font-semibold text-slate-900 dark:text-white mb-2">
                                Full Uncapped Stage-2C Discoveries (
                                {caseRes.transparency.discoveries.terminology.length} terms ·{' '}
                                {caseRes.transparency.discoveries.concepts.length} concepts ·{' '}
                                {caseRes.transparency.discoveries.references.length} refs)
                              </div>
                              <pre className="text-[11px] font-mono overflow-x-auto max-h-60 p-2.5 rounded bg-slate-950 text-slate-100">
                                {JSON.stringify(caseRes.transparency.discoveries, null, 2)}
                              </pre>
                            </div>
                          </div>
                        )}

                        {caseTraceTab === 'stage2d' && (
                          <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2">
                            {caseRes.transparency.nextToolCalls.map((nc, idx) => (
                              <div
                                key={idx}
                                className="p-2 rounded bg-slate-50 dark:bg-slate-950 text-xs space-y-0.5"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-mono text-[10px] uppercase px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800">
                                    {nc.category}
                                  </span>
                                  <span className="text-[11px] text-slate-500">
                                    depth={nc.arguments.depth} · domains={nc.arguments.requiredDomains.join(', ') || 'any'}
                                  </span>
                                </div>
                                <div className="font-medium text-slate-900 dark:text-white">
                                  {nc.arguments.query}
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  Gap addressed: {nc.gapAddressed}
                                </div>
                              </div>
                            ))}
                            {caseRes.transparency.nextToolCalls.length === 0 && (
                              <div className="text-xs text-slate-400">No follow-up tool calls generated.</div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center">
            <Scale className="w-8 h-8 text-slate-400 mx-auto mb-2" />
            <div className="text-sm font-semibold text-slate-900 dark:text-white">
              No Standards Benchmark Runs Saved Yet
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md mx-auto">
              Select a stock suite above and click Run Standards Suite to score all 5 pipeline stages, save the run to Postgres, and compare configurations apples-to-apples.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
