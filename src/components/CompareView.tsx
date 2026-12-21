import React, { useMemo } from 'react';
import { Repeat } from 'lucide-react';
import { compareRuns } from '../lib/diffUtils.ts';
import type { SearchRunRecord } from '../types/search.ts';

interface CompareViewProps {
  runs: SearchRunRecord[];
  compareAId: string | null;
  compareBId: string | null;
  onChangeCompareA: (id: string) => void;
  onChangeCompareB: (id: string) => void;
  onRunRepeatability: () => void;
  isBenchmarking: boolean;
}

export function CompareView({
  runs,
  compareAId,
  compareBId,
  onChangeCompareA,
  onChangeCompareB,
  onRunRepeatability,
  isBenchmarking,
}: CompareViewProps) {
  const runA = useMemo(
    () => runs.find((r) => r.id === compareAId) || runs[0] || null,
    [runs, compareAId]
  );
  const runB = useMemo(
    () => runs.find((r) => r.id === compareBId) || runs[1] || runs[0] || null,
    [runs, compareBId]
  );

  const report = useMemo(() => {
    if (!runA || !runB) return null;
    return compareRuns(runA, runB);
  }, [runA, runB]);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-5 bg-white dark:bg-slate-950 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Side-by-Side Run Diff &amp; Repeatability Benchmark
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Measure search determinism across runs by comparing executed Google queries, source domain overlap, citation coverage, and structured JSON output drift.
          </p>
        </div>

        <button
          type="button"
          disabled={isBenchmarking}
          onClick={onRunRepeatability}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded transition-colors whitespace-nowrap shrink-0"
        >
          <Repeat className="w-3.5 h-3.5" />
          {isBenchmarking ? 'Running 2x Benchmark...' : 'Run Repeatability Check (2x)'}
        </button>
      </div>

      {runs.length < 2 ? (
        <div className="p-8 border border-dashed border-slate-200 dark:border-slate-800 rounded text-center space-y-2">
          <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
            At least two search runs are needed to compare
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Execute two searches in the Console—or click <strong>Run Repeatability Check (2x)</strong> above to execute your current configuration twice and measure drift automatically.
          </p>
        </div>
      ) : (
        <>
          {/* Run Selectors */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Baseline Run (A)
              </label>
              <select
                value={runA?.id || ''}
                onChange={(e) => onChangeCompareA(e.target.value)}
                className="w-full px-2.5 py-2 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100"
              >
                {runs.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title.slice(0, 50)} · {r.config.model} · {new Date(r.createdAt).toLocaleTimeString()}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Comparison Run (B)
              </label>
              <select
                value={runB?.id || ''}
                onChange={(e) => onChangeCompareB(e.target.value)}
                className="w-full px-2.5 py-2 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100"
              >
                {runs.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title.slice(0, 50)} · {r.config.model} · {new Date(r.createdAt).toLocaleTimeString()}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {report && runA && runB && (
            <>
              {/* Metric Summary Strip */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 py-4 border-y border-slate-200 dark:border-slate-800">
                <div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Query Overlap (Jaccard)
                  </p>
                  <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                    {report.queryDiff.jaccardPercent}%
                  </p>
                  <p className="text-[11px] font-mono tabular-nums text-slate-500">
                    {report.queryDiff.shared.length} shared
                  </p>
                </div>

                <div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Source Domain Overlap
                  </p>
                  <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                    {report.domainDiff.jaccardPercent}%
                  </p>
                  <p className="text-[11px] font-mono tabular-nums text-slate-500">
                    {report.domainDiff.shared.length} shared domains
                  </p>
                </div>

                <div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Citation Coverage (A vs B)
                  </p>
                  <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                    {report.groundingCoverageA}% / {report.groundingCoverageB}%
                  </p>
                  <p className="text-[11px] font-mono tabular-nums text-slate-500">
                    {runA.sources.length} vs {runB.sources.length} URLs
                  </p>
                </div>

                <div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Latency &amp; Fingerprint
                  </p>
                  <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                    {(runA.durationMs / 1000).toFixed(1)}s / {(runB.durationMs / 1000).toFixed(1)}s
                  </p>
                  <p className="text-[11px] font-mono tabular-nums text-slate-500">
                    {runA.configFingerprint === runB.configFingerprint
                      ? 'Same config hash'
                      : 'Different configs'}
                  </p>
                </div>
              </div>

              {/* Query & Source Domain Set Diffs */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="space-y-2.5">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Executed Search Queries Diff
                  </h3>
                  <div className="border border-slate-200 dark:border-slate-800 rounded-md divide-y divide-slate-200 dark:divide-slate-800 text-xs font-mono">
                    {report.queryDiff.shared.map((q, i) => (
                      <div key={`sh_${i}`} className="px-3 py-2 flex justify-between gap-2">
                        <span className="text-slate-800 dark:text-slate-200 break-all">{q}</span>
                        <span className="text-emerald-700 dark:text-emerald-400 shrink-0">Both</span>
                      </div>
                    ))}
                    {report.queryDiff.onlyA.map((q, i) => (
                      <div key={`a_${i}`} className="px-3 py-2 flex justify-between gap-2 bg-amber-50/40 dark:bg-amber-950/15">
                        <span className="text-slate-800 dark:text-slate-200 break-all">{q}</span>
                        <span className="text-amber-700 dark:text-amber-400 shrink-0">Only A</span>
                      </div>
                    ))}
                    {report.queryDiff.onlyB.map((q, i) => (
                      <div key={`b_${i}`} className="px-3 py-2 flex justify-between gap-2 bg-blue-50/40 dark:bg-blue-950/15">
                        <span className="text-slate-800 dark:text-slate-200 break-all">{q}</span>
                        <span className="text-blue-700 dark:text-blue-400 shrink-0">Only B</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="space-y-2.5">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Source Domain Overlap
                  </h3>
                  <div className="border border-slate-200 dark:border-slate-800 rounded-md divide-y divide-slate-200 dark:divide-slate-800 text-xs font-mono">
                    {report.domainDiff.shared.map((d, i) => (
                      <div key={`dsh_${i}`} className="px-3 py-2 flex justify-between gap-2">
                        <span className="text-slate-800 dark:text-slate-200">{d}</span>
                        <span className="text-emerald-700 dark:text-emerald-400 shrink-0">Both</span>
                      </div>
                    ))}
                    {report.domainDiff.onlyA.map((d, i) => (
                      <div key={`da_${i}`} className="px-3 py-2 flex justify-between gap-2 bg-amber-50/40 dark:bg-amber-950/15">
                        <span className="text-slate-800 dark:text-slate-200">{d}</span>
                        <span className="text-amber-700 dark:text-amber-400 shrink-0">Only A</span>
                      </div>
                    ))}
                    {report.domainDiff.onlyB.map((d, i) => (
                      <div key={`db_${i}`} className="px-3 py-2 flex justify-between gap-2 bg-blue-50/40 dark:bg-blue-950/15">
                        <span className="text-slate-800 dark:text-slate-200">{d}</span>
                        <span className="text-blue-700 dark:text-blue-400 shrink-0">Only B</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Key-by-Key Structured JSON Field Diff */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Structured JSON Output Field Diff
                </h3>
                <div className="border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden divide-y divide-slate-200 dark:divide-slate-800">
                  {report.fieldDiffs.map((diff) => (
                    <div key={diff.key} className="p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {diff.key}
                        </span>
                        <span
                          className={`text-[11px] font-mono uppercase ${
                            diff.status === 'identical'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {diff.status.replace('_', ' ')}
                        </span>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs font-mono">
                        <pre className="p-2.5 bg-slate-50 dark:bg-slate-900 rounded border border-slate-200/70 dark:border-slate-800 whitespace-pre-wrap break-words text-slate-700 dark:text-slate-300 m-0 max-h-48 overflow-auto">
                          {diff.valueA}
                        </pre>
                        <pre className="p-2.5 bg-slate-50 dark:bg-slate-900 rounded border border-slate-200/70 dark:border-slate-800 whitespace-pre-wrap break-words text-slate-700 dark:text-slate-300 m-0 max-h-48 overflow-auto">
                          {diff.valueB}
                        </pre>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
