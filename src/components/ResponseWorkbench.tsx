import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Play,
  ShieldCheck,
} from 'lucide-react';
import { JsonViewer } from './JsonViewer.tsx';
import { Aglc4LinkedText } from './Aglc4LinkedText.tsx';
import {
  collectStringsFromUnknown,
  extractUniqueResolvedAglc4Citations,
  isSafeHttpUrl,
  type Aglc4ContextSource,
} from '../lib/aglc4Resolver.ts';
import type {
  DeepResearchStepView,
  RecommendedSearchItem,
  SearchRunRecord,
} from '../types/search.ts';

export type InspectorTab =
  | 'llm-envelope'
  | 'structured'
  | 'queries-sources'
  | 'discoveries'
  | 'raw';

interface ResponseWorkbenchProps {
  run: SearchRunRecord | null;
  allRuns: SearchRunRecord[];
  isRunning: boolean;
  runningStatusText: string;
  liveDeepResearchSteps: DeepResearchStepView[];
  errorMessage: string | null;
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  onExecuteFollowUp: (item: RecommendedSearchItem) => Promise<void>;
  executingFollowUpId: string | null;
  onVerifyUrl: (sourceIndex: number, claimText: string) => Promise<void>;
  verifyingSourceIndex: number | null;
  onPivotTermToPrompt: (term: string) => void;
  onSelectRun: (runId: string) => void;
}

const CATEGORY_LABELS: Record<RecommendedSearchItem['category'], string> = {
  narrowing: 'Narrowing',
  broadening: 'Broadening',
  adversarial: 'Adversarial Check',
  terminology_pivot: 'Terminology Pivot',
};

export function ResponseWorkbench({
  run,
  allRuns,
  isRunning,
  runningStatusText,
  liveDeepResearchSteps,
  errorMessage,
  activeTab,
  onTabChange,
  onExecuteFollowUp,
  executingFollowUpId,
  onVerifyUrl,
  verifyingSourceIndex,
  onPivotTermToPrompt,
  onSelectRun,
}: ResponseWorkbenchProps) {
  const [selectedClaimIndex, setSelectedClaimIndex] = useState<number | null>(null);
  const [rawStageIdx, setRawStageIdx] = useState(0);
  const [rawDirection, setRawDirection] = useState<'both' | 'request' | 'response'>('both');
  const [expandedFollowUpIds, setExpandedFollowUpIds] = useState<Record<string, boolean>>({});

  const runsById = useMemo(() => {
    const map = new Map<string, SearchRunRecord>();
    for (const r of allRuns) map.set(r.id, r);
    return map;
  }, [allRuns]);

  const highlightedSourceIndices = useMemo(() => {
    if (!run || selectedClaimIndex === null) return new Set<number>();
    const claim = run.claimMappings[selectedClaimIndex];
    return new Set<number>(claim?.sourceIndices || []);
  }, [run, selectedClaimIndex]);

  const groundedCount = useMemo(() => {
    if (!run) return 0;
    return run.claimMappings.filter((c) => c.groundingStatus !== 'ungrounded').length;
  }, [run]);

  const aglc4ContextSources = useMemo<Aglc4ContextSource[]>(() => {
    if (!run) return [];
    const list: Aglc4ContextSource[] = run.sources.map((s) => ({
      index: s.index,
      uri: s.uri,
      title: s.title,
      domain: s.domain,
      excerpt: s.urlVerification?.excerpt,
    }));

    const seenUris = new Set(list.map((s) => s.uri));
    let nextIdx = list.length;
    for (const seedUrl of run.config.seedUrls || []) {
      if (!isSafeHttpUrl(seedUrl) || seenUris.has(seedUrl)) continue;
      seenUris.add(seedUrl);
      let domain = seedUrl;
      try {
        domain = new URL(seedUrl).hostname.replace(/^www\./, '');
      } catch {
        // ignore
      }
      list.push({
        index: nextIdx++,
        uri: seedUrl,
        title: seedUrl,
        domain,
      });
    }
    return list;
  }, [run]);

  const aglc4CitationsIndex = useMemo(() => {
    if (!run) return [];
    const entries: Array<{ text: string; preferredSourceIndices?: number[] }> = [];

    for (const claim of run.claimMappings) {
      entries.push({ text: claim.claimText, preferredSourceIndices: claim.sourceIndices });
    }
    for (const str of collectStringsFromUnknown(run.structuredOutput)) {
      entries.push({ text: str });
    }
    for (const gap of run.epistemic.coverageGaps) {
      entries.push({ text: gap });
    }
    for (const conf of run.epistemic.conflicts) {
      entries.push({ text: `${conf.topic} ${conf.summary}` });
    }
    for (const ref of run.discoveries.references) {
      entries.push({ text: `${ref.title} ${ref.identifier || ''} ${ref.context}` });
    }

    return extractUniqueResolvedAglc4Citations(entries, aglc4ContextSources);
  }, [run, aglc4ContextSources]);

  const resolvedAglc4Count = useMemo(
    () => aglc4CitationsIndex.filter((c) => c.resolved).length,
    [aglc4CitationsIndex]
  );

  const renderAglc4JsonLine = useMemo(() => {
    if (aglc4ContextSources.length === 0 && aglc4CitationsIndex.length === 0) return undefined;
    return (line: string) => (
      <Aglc4LinkedText text={line} sources={aglc4ContextSources} />
    );
  }, [aglc4ContextSources, aglc4CitationsIndex.length]);

  const safeStageIdx = run && rawStageIdx < run.rawApiCalls.length ? rawStageIdx : 0;
  const activeStage = run?.rawApiCalls[safeStageIdx] || null;

  const tabs: Array<{ id: InspectorTab; label: string }> = [
    { id: 'llm-envelope', label: 'LLM Envelope' },
    { id: 'structured', label: 'Structured & Claims' },
    { id: 'queries-sources', label: 'Queries & Sources' },
    { id: 'discoveries', label: 'Discoveries & Follow-ups' },
    { id: 'raw', label: 'Raw Inspector' },
  ];

  const toggleFollowUpExpand = (id: string) => {
    setExpandedFollowUpIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <section className="flex flex-col h-full min-h-0 bg-white dark:bg-slate-950">
      {/* Workbench Header + Tab Bar */}
      <div className="px-4 pt-3 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {run ? run.title : 'Response & Grounding Inspector'}
            </h2>
            {run ? (
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                <span>{run.config.model}</span>
                {run.groundingIntegrity && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span
                      className={
                        run.groundingIntegrity.status === 'grounding_failed' ||
                        run.groundingIntegrity.status === 'custom_api_failed'
                          ? 'text-red-600 dark:text-red-400 font-semibold'
                          : run.groundingIntegrity.status === 'grounded'
                          ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                          : 'text-amber-700 dark:text-amber-400'
                      }
                    >
                      {run.groundingIntegrity.status}
                    </span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span>{(run.durationMs / 1000).toFixed(2)}s</span>
                <span aria-hidden="true">·</span>
                <span>{run.executedQueries.length} queries</span>
                {run.customToolCalls && run.customToolCalls.length > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{run.customToolCalls.length} API calls</span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span>{run.sources.length} sources</span>
                <span aria-hidden="true">·</span>
                <span>
                  {groundedCount}/{run.claimMappings.length} claims cited
                </span>
                <span aria-hidden="true">·</span>
                <span>~{run.tokenEstimates.compactLlmTokens.toLocaleString()} LLM tok</span>
              </div>
            ) : (
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Execute a search to inspect structured JSON, raw API payloads, executed queries, claims, and follow-ups.
              </p>
            )}
          </div>
        </div>

        <nav className="flex items-center gap-5 overflow-x-auto -mb-px">
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onTabChange(tab.id)}
                className={`pb-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'border-blue-600 text-blue-700 dark:border-blue-500 dark:text-blue-400'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Main Content Viewport */}
      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {errorMessage && (
          <div className="p-3 border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 rounded text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold">Execution Error</p>
              <p className="leading-relaxed">{errorMessage}</p>
            </div>
          </div>
        )}

        {run &&
          run.groundingIntegrity &&
          (run.groundingIntegrity.status === 'grounding_failed' ||
            run.groundingIntegrity.status === 'custom_api_failed') && (
            <div className="p-3.5 border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 rounded text-xs text-red-800 dark:text-red-200 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
              <div className="space-y-1.5 min-w-0">
                <p className="font-semibold">
                  {run.groundingIntegrity.status === 'custom_api_failed'
                    ? 'Custom API Retrieval Failed (Fail-Fast Halted)'
                    : 'Grounding Integrity Failure — No Sources Returned'}
                </p>
                <p className="leading-relaxed">
                  {run.groundingIntegrity.failureReason ||
                    'Retrieval did not return verifiable sources. Downstream extraction and auditing stages were skipped fail-fast.'}
                </p>
                {run.groundingIntegrity.httpErrors && run.groundingIntegrity.httpErrors.length > 0 && (
                  <ul className="space-y-0.5 font-mono text-[11px] text-red-700 dark:text-red-300 pt-1">
                    {run.groundingIntegrity.httpErrors.map((err, i) => (
                      <li key={i}>
                        {err.toolName} ({err.path}): {err.error}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

        {isRunning && (
          <div className="p-4 border border-slate-200 dark:border-slate-800 rounded bg-slate-50/70 dark:bg-slate-900/50 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                {runningStatusText || 'Executing Gemini grounded search pipeline...'}
              </span>
              <span className="text-xs font-mono text-blue-600 dark:text-blue-400">
                In progress
              </span>
            </div>

            {liveDeepResearchSteps.length > 0 ? (
              <div className="space-y-1.5 max-h-60 overflow-y-auto pt-2 border-t border-slate-200 dark:border-slate-800">
                {liveDeepResearchSteps.map((step) => (
                  <div
                    key={step.index}
                    className="text-xs flex items-start gap-2.5 text-slate-700 dark:text-slate-300"
                  >
                    <span className="font-mono text-[11px] text-slate-400 dark:text-slate-500 shrink-0 w-32 truncate">
                      {step.type}
                    </span>
                    <span className="leading-snug">{step.summary}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="h-3 bg-slate-200/80 dark:bg-slate-800 rounded w-3/4 animate-pulse" />
                <div className="h-3 bg-slate-200/80 dark:bg-slate-800 rounded w-1/2 animate-pulse" />
                <div className="h-3 bg-slate-200/80 dark:bg-slate-800 rounded w-5/6 animate-pulse" />
              </div>
            )}
          </div>
        )}

        {!isRunning && !run && !errorMessage && (
          <div className="h-full flex flex-col items-center justify-center text-center py-16 px-6">
            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Ready to test a grounded search contract
            </p>
            <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 max-w-md leading-relaxed">
              Configure your prompt, model, domain filters, and JSON response schema on the left, then click Run Search to inspect the compact LLM envelope, claim citations, executed Google queries, discoveries, and raw API payloads.
            </p>
          </div>
        )}

        {/* TAB 1: COMPACT LLM ENVELOPE */}
        {run && activeTab === 'llm-envelope' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
              <div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Compact LLM Payload
                </p>
                <p className="text-base font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                  ~{run.tokenEstimates.compactLlmTokens.toLocaleString()} tokens
                </p>
              </div>
              <div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Full Raw Debug Payload
                </p>
                <p className="text-base font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                  ~{run.tokenEstimates.fullDebugTokens.toLocaleString()} tokens
                </p>
              </div>
              <div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Context Window Saved
                </p>
                <p className="text-base font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400 mt-0.5">
                  {run.tokenEstimates.savedPercent}% reduction
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
              <span>
                Machine-readable payload returned to calling LLMs via{' '}
                <code className="font-mono text-slate-900 dark:text-slate-200">
                  POST /api/tools/execute
                </code>
                .
              </span>
              <span className="font-mono text-[11px] text-slate-500">
                Strict Citations Gate: {run.config.strictCitations ? 'Enabled' : 'Disabled'} ·
                Fingerprint {run.configFingerprint}
              </span>
            </div>

            <JsonViewer
              data={run.llmEnvelope}
              title="Compact LLM Return Envelope (JSON)"
              maxHeightClass="max-h-[580px]"
              renderLine={renderAglc4JsonLine}
            />
          </div>
        )}

        {/* TAB 2: STRUCTURED OUTPUT, EPISTEMIC AUDIT & CLAIM-TO-CITATION MAPPING */}
        {run && activeTab === 'structured' && (
          <div className="space-y-6">
            {/* Epistemic Signals Bar */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
              <div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Epistemic Confidence
                </p>
                <p
                  className={`text-sm font-semibold mt-0.5 capitalize ${
                    run.epistemic.confidence === 'high'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : run.epistemic.confidence === 'medium'
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-red-700 dark:text-red-400'
                  }`}
                >
                  {run.epistemic.confidence} confidence
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-snug">
                  <Aglc4LinkedText
                    text={run.epistemic.confidenceRationale}
                    sources={aglc4ContextSources}
                  />
                </p>
              </div>

              <div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Data Freshness
                </p>
                <p className="text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                  {run.epistemic.dataFreshness.oldestDate} — {run.epistemic.dataFreshness.newestDate}
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-snug">
                  {run.epistemic.dataFreshness.summary}
                </p>
              </div>

              <div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Coverage Gaps &amp; Conflicts
                </p>
                <p className="text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                  {run.epistemic.coverageGaps.length} gaps · {run.epistemic.conflicts.length}{' '}
                  conflicts
                </p>
                {run.epistemic.coverageGaps.length > 0 && (
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 line-clamp-2">
                    <Aglc4LinkedText
                      text={run.epistemic.coverageGaps[0]}
                      sources={aglc4ContextSources}
                    />
                  </p>
                )}
              </div>
            </div>

            {/* Automated AGLC4 Citation Link-Resolver Index */}
            {aglc4CitationsIndex.length > 0 && (
              <div className="space-y-2 pb-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    AGLC4 Citation Link-Resolver
                  </h3>
                  <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {resolvedAglc4Count}/{aglc4CitationsIndex.length} linked to official context sources
                  </span>
                </div>
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-slate-500 dark:text-slate-400">
                        <th className="py-1.5 px-3 font-medium">AGLC4 Citation</th>
                        <th className="py-1.5 px-3 font-medium">Format</th>
                        <th className="py-1.5 px-3 font-medium">Resolved Context Source</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {aglc4CitationsIndex.map((cit, idx) => (
                        <tr
                          key={`${cit.kind}_${cit.normalized}_${idx}`}
                          className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40"
                        >
                          <td className="py-2 px-3 align-top font-mono text-[11px] text-slate-900 dark:text-slate-100">
                            {cit.resolved && cit.source ? (
                              <a
                                href={cit.source.uri}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-blue-700 dark:text-blue-400 hover:underline font-medium"
                              >
                                <span>{cit.raw}</span>
                                <ExternalLink className="w-3 h-3 shrink-0" />
                              </a>
                            ) : (
                              <span>{cit.raw}</span>
                            )}
                          </td>
                          <td className="py-2 px-3 align-top font-mono text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {cit.kind === 'neutral_case'
                              ? 'Neutral Case'
                              : cit.kind === 'reported_case'
                              ? 'Law Report'
                              : 'Legislation'}
                          </td>
                          <td className="py-2 px-3 align-top text-[11px]">
                            {cit.resolved && cit.source ? (
                              <div className="space-y-0.5">
                                <a
                                  href={cit.source.uri}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="font-mono text-emerald-700 dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
                                >
                                  <span>
                                    [{cit.source.index + 1}] {cit.source.domain}
                                  </span>
                                  <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                                </a>
                                {cit.matchReason && (
                                  <p className="text-slate-500 dark:text-slate-400">
                                    {cit.matchReason}
                                  </p>
                                )}
                              </div>
                            ) : (
                              <span className="font-mono text-amber-700 dark:text-amber-400">
                                No matching official URL in run context
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Structured JSON Output */}
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Schema-Validated Structured Output
              </h3>
              {run.structuredOutput === null ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 p-3 border border-slate-200 dark:border-slate-800 rounded bg-slate-50/60 dark:bg-slate-900/40">
                  No structured extraction output was generated for this run (either Stage 2A was disabled or skipped fail-fast due to retrieval/grounding failure).
                </p>
              ) : (
                <JsonViewer
                  data={run.structuredOutput}
                  title="structuredData"
                  maxHeightClass="max-h-[320px]"
                  renderLine={renderAglc4JsonLine}
                />
              )}
            </div>

            {/* Epistemic Gaps, Conflicts & Rubric */}
            {(run.epistemic.coverageGaps.length > 0 ||
              run.epistemic.conflicts.length > 0 ||
              run.rubricAudit.length > 0) && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Unverified Gaps &amp; Source Conflicts
                  </h3>
                  {run.epistemic.coverageGaps.length === 0 &&
                  run.epistemic.conflicts.length === 0 ? (
                    <p className="text-xs text-slate-500">No gaps or conflicts flagged.</p>
                  ) : (
                    <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
                      {run.epistemic.coverageGaps.map((gap, i) => (
                        <li key={`gap_${i}`} className="leading-relaxed">
                          <span className="font-mono text-[11px] text-amber-700 dark:text-amber-400 mr-1.5">
                            Gap:
                          </span>
                          <Aglc4LinkedText text={gap} sources={aglc4ContextSources} />
                        </li>
                      ))}
                      {run.epistemic.conflicts.map((conf, i) => (
                        <li key={`conf_${i}`} className="leading-relaxed">
                          <span className="font-mono text-[11px] text-red-700 dark:text-red-400 mr-1.5">
                            Conflict ({conf.topic}):
                          </span>
                          <Aglc4LinkedText
                            text={`${conf.summary} (${conf.sourceA} vs ${conf.sourceB})`}
                            sources={aglc4ContextSources}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {run.rubricAudit.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Consistency Rubric Audit
                    </h3>
                    <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                      {run.rubricAudit.map((item, idx) => (
                        <div key={idx} className="py-1.5 flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-xs text-slate-800 dark:text-slate-200">
                              {item.criterion}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                              <Aglc4LinkedText text={item.note} sources={aglc4ContextSources} />
                            </p>
                          </div>
                          <span
                            className={`text-[11px] font-mono uppercase shrink-0 ${
                              item.status === 'pass'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : item.status === 'partial'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-red-700 dark:text-red-400'
                            }`}
                          >
                            {item.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Claim-to-Citation Mapping */}
            <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Claim-to-Citation Mapping &amp; Live URL Verification
                </h3>
                <span className="text-[11px] font-mono tabular-nums text-slate-500">
                  Click any claim to highlight backing sources
                </span>
              </div>

              {run.claimMappings.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No span-level grounding supports were returned by the API for this run (switch Schema Strategy to Two-Stage for maximum claim granularity).
                </p>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md">
                  {run.claimMappings.map((claim, idx) => {
                    const isSelected = selectedClaimIndex === idx;
                    const backingSources = claim.sourceIndices
                      .map((si) => run.sources[si])
                      .filter(Boolean);

                    return (
                      <div
                        key={idx}
                        onClick={() => setSelectedClaimIndex(isSelected ? null : idx)}
                        className={`p-3 cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-blue-50/60 dark:bg-blue-950/25'
                            : 'hover:bg-slate-50/70 dark:hover:bg-slate-900/40'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <p className="text-xs leading-relaxed text-slate-800 dark:text-slate-200">
                            <Aglc4LinkedText
                              text={claim.claimText}
                              sources={aglc4ContextSources}
                              preferredSourceIndices={claim.sourceIndices}
                            />
                          </p>
                          <span
                            className={`text-[11px] font-mono shrink-0 ${
                              claim.groundingStatus === 'url_verified'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : claim.groundingStatus === 'grounded'
                                ? 'text-blue-700 dark:text-blue-400'
                                : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            {claim.groundingStatus === 'url_verified'
                              ? 'URL Verified'
                              : claim.groundingStatus === 'grounded'
                              ? `Cited [${claim.sourceIndices.map((i) => i + 1).join(', ')}]`
                              : 'Ungrounded'}
                          </span>
                        </div>

                        {backingSources.length > 0 && (
                          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5">
                            {backingSources.map((src) => (
                              <div
                                key={src.index}
                                className="inline-flex items-center gap-2 text-[11px]"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <a
                                  href={src.uri}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="font-mono text-slate-600 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 underline-offset-2 hover:underline inline-flex items-center gap-1"
                                >
                                  [{src.index + 1}] {src.domain}
                                  <ExternalLink className="w-2.5 h-2.5" />
                                </a>
                                <button
                                  type="button"
                                  disabled={verifyingSourceIndex === src.index}
                                  onClick={() => onVerifyUrl(src.index, claim.claimText)}
                                  className="text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:underline disabled:opacity-50"
                                >
                                  {verifyingSourceIndex === src.index
                                    ? 'Verifying...'
                                    : src.urlVerification
                                    ? `Re-verify (${src.urlVerification.status.replace('_', ' ')})`
                                    : 'Verify URL'}
                                </button>
                              </div>
                            ))}
                          </div>
                        )}

                        {isSelected &&
                          backingSources.some((s) => s.urlVerification) && (
                            <div className="mt-2.5 pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                              {backingSources
                                .filter((s) => s.urlVerification)
                                .map((s) => (
                                  <div
                                    key={`ver_${s.index}`}
                                    className="text-xs text-slate-700 dark:text-slate-300 space-y-0.5"
                                  >
                                    <p className="font-medium">
                                      [{s.index + 1}] {s.domain} —{' '}
                                      <span className="font-mono uppercase text-[11px]">
                                        {s.urlVerification!.status.replace('_', ' ')}
                                      </span>
                                    </p>
                                    <p className="text-slate-600 dark:text-slate-400">
                                      <Aglc4LinkedText
                                        text={s.urlVerification!.verdict}
                                        sources={aglc4ContextSources}
                                        preferredSourceIndices={[s.index]}
                                      />
                                    </p>
                                    <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                                      Excerpt: "
                                      <Aglc4LinkedText
                                        text={s.urlVerification!.excerpt}
                                        sources={aglc4ContextSources}
                                        preferredSourceIndices={[s.index]}
                                      />
                                      "
                                    </p>
                                  </div>
                                ))}
                            </div>
                          )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: EXECUTED QUERIES & SOURCE AUDIT TABLE */}
        {run && activeTab === 'queries-sources' && (
          <div className="space-y-6">
            {run.customToolCalls && run.customToolCalls.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Custom API Function Calls Generated by Gemini
                  </h3>
                  <span className="text-xs font-mono tabular-nums text-slate-500">
                    {run.customToolCalls.length} calls · {run.customToolCalls[0].executionMode}
                  </span>
                </div>

                <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md">
                  {run.customToolCalls.map((tc, idx) => (
                    <div key={`${tc.toolName}_${idx}`} className="p-3 space-y-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 font-mono min-w-0">
                          <span className="text-[11px] tabular-nums text-slate-400">
                            R{tc.round}
                          </span>
                          <span className="font-semibold text-blue-700 dark:text-blue-400">
                            {tc.toolName}
                          </span>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {tc.resolvedMethod} {tc.resolvedPath}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums shrink-0">
                          {tc.error ? (
                            <span className="text-red-600 dark:text-red-400 font-medium">
                              ERROR · {tc.error}
                            </span>
                          ) : tc.executionMode === 'dry-run' ? (
                            <span className="text-amber-700 dark:text-amber-400 font-medium">
                              DRY-RUN
                            </span>
                          ) : (
                            <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                              HTTP {tc.httpStatus ?? 200} · {tc.durationMs}ms
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="space-y-1">
                        <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          Generated Arguments (Query Terms &amp; Filters)
                        </p>
                        <JsonViewer data={tc.args} maxHeightClass="max-h-48" searchable={false} />
                      </div>

                      {tc.executionMode === 'live' && (
                        <div className="space-y-1">
                          <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            API Response Returned to Gemini
                          </p>
                          <JsonViewer
                            data={tc.responsePreview}
                            maxHeightClass="max-h-60"
                            searchable={false}
                          />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Executed Queries (Search &amp; Tool Invocations)
                </h3>
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  {run.executedQueries.length} executed
                </span>
              </div>

              {run.executedQueries.length === 0 ? (
                <p className="text-xs text-slate-500">
                  No Google Search queries were reported in groundingMetadata for this run.
                </p>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md">
                  {run.executedQueries.map((q, idx) => (
                    <div
                      key={idx}
                      className="px-3 py-2 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="font-mono text-[11px] text-slate-400 tabular-nums w-5">
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <span className="font-mono text-slate-800 dark:text-slate-200 break-all">
                          {q}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => onPivotTermToPrompt(q)}
                        className="text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
                      >
                        Load in prompt
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Grounding Source Audit Table
                </h3>
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  {run.sources.length} unique URLs
                </span>
              </div>

              {run.sources.length === 0 ? (
                <p className="text-xs text-slate-500">No grounding source chunks returned.</p>
              ) : (
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-slate-500 dark:text-slate-400">
                        <th className="py-2 px-3 font-medium w-10">#</th>
                        <th className="py-2 px-3 font-medium">Source Title &amp; URL</th>
                        <th className="py-2 px-3 font-medium">Domain Policy</th>
                        <th className="py-2 px-3 font-medium text-right">Citations</th>
                        <th className="py-2 px-3 font-medium text-right">URL Verify</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {run.sources.map((src) => {
                        const isHighlighted = highlightedSourceIndices.has(src.index);
                        return (
                          <tr
                            key={src.index}
                            className={`transition-colors ${
                              isHighlighted
                                ? 'bg-blue-50/70 dark:bg-blue-950/30'
                                : 'hover:bg-slate-50/70 dark:hover:bg-slate-900/40'
                            }`}
                          >
                            <td className="py-2.5 px-3 font-mono tabular-nums text-slate-400 align-top">
                              {src.index + 1}
                            </td>
                            <td className="py-2.5 px-3 align-top max-w-sm">
                              <a
                                href={src.uri}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-medium text-slate-900 dark:text-slate-100 hover:text-blue-600 dark:hover:text-blue-400 inline-flex items-center gap-1"
                              >
                                <span className="line-clamp-1">{src.title}</span>
                                <ExternalLink className="w-3 h-3 shrink-0" />
                              </a>
                              <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                {src.domain}
                                {src.leg ? ` · ${src.leg}` : ''}
                              </p>
                              {src.urlVerification && (
                                <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-1 leading-snug">
                                  <span className="font-mono uppercase mr-1">
                                    {src.urlVerification.status.replace('_', ' ')}:
                                  </span>
                                  {src.urlVerification.verdict}
                                </p>
                              )}
                            </td>
                            <td className="py-2.5 px-3 align-top font-mono text-[11px]">
                              <span
                                className={
                                  src.filterStatus === 'allowed'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : src.filterStatus === 'blocked'
                                    ? 'text-red-700 dark:text-red-400'
                                    : 'text-slate-500 dark:text-slate-400'
                                }
                              >
                                {src.filterStatus === 'allowed'
                                  ? 'Allowed'
                                  : src.filterStatus === 'blocked'
                                  ? 'Blocked'
                                  : 'Neutral'}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 align-top text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                              {src.supportCount}
                            </td>
                            <td className="py-2.5 px-3 align-top text-right">
                              <button
                                type="button"
                                disabled={verifyingSourceIndex === src.index}
                                onClick={() =>
                                  onVerifyUrl(
                                    src.index,
                                    run.claimMappings.find((c) =>
                                      c.sourceIndices.includes(src.index)
                                    )?.claimText || run.resolvedPrompt
                                  )
                                }
                                className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline disabled:opacity-50 whitespace-nowrap"
                              >
                                <ShieldCheck className="w-3.5 h-3.5" />
                                {verifyingSourceIndex === src.index
                                  ? 'Reading...'
                                  : src.urlVerification
                                  ? 'Re-check'
                                  : 'Verify URL'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 4: DISCOVERIES & EXECUTABLE FOLLOW-UP SEARCHES */}
        {run && activeTab === 'discoveries' && (
          <div className="space-y-6">
            {/* Executable Recommended Follow-Up Searches */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Recommended Follow-Up &amp; Alternative Query Formulations
                </h3>
                <span className="text-[11px] font-mono tabular-nums text-slate-500">
                  {run.recommendedSearches.length} machine-actionable calls
                </span>
              </div>

              {run.recommendedSearches.length === 0 ? (
                <p className="text-xs text-slate-500">No follow-up queries generated.</p>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md">
                  {run.recommendedSearches.map((rec) => {
                    const childRun = rec.childRunId ? runsById.get(rec.childRunId) : undefined;
                    const isExpanded = Boolean(expandedFollowUpIds[rec.id]);
                    const isExecutingThis = executingFollowUpId === rec.id;

                    return (
                      <div key={rec.id} className="p-3.5 space-y-2.5">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                              <span className="text-slate-800 dark:text-slate-200 font-medium">
                                {CATEGORY_LABELS[rec.category]}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>depth: {rec.toolPayload.depth}</span>
                              {rec.targetDomains.length > 0 && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>domains: {rec.targetDomains.join(', ')}</span>
                                </>
                              )}
                            </div>
                            <p className="text-xs font-mono text-slate-900 dark:text-slate-100 leading-relaxed">
                              {rec.query}
                            </p>
                            <p className="text-xs text-slate-600 dark:text-slate-400 leading-snug">
                              {rec.rationale} —{' '}
                              <span className="text-slate-700 dark:text-slate-300">
                                Closes gap: {rec.gapAddressed}
                              </span>
                            </p>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {childRun && (
                              <button
                                type="button"
                                onClick={() => toggleFollowUpExpand(rec.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-900 whitespace-nowrap"
                              >
                                {isExpanded ? (
                                  <ChevronDown className="w-3.5 h-3.5" />
                                ) : (
                                  <ChevronRight className="w-3.5 h-3.5" />
                                )}
                                Result ({childRun.sources.length} src)
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={Boolean(executingFollowUpId)}
                              onClick={async () => {
                                await onExecuteFollowUp(rec);
                                setExpandedFollowUpIds((prev) => ({ ...prev, [rec.id]: true }));
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded transition-colors whitespace-nowrap"
                            >
                              <Play className="w-3 h-3 fill-current" />
                              {isExecutingThis
                                ? 'Running...'
                                : childRun
                                ? 'Re-run'
                                : 'Execute'}
                            </button>
                          </div>
                        </div>

                        {/* Inline Expandable Sub-Run Result Drawer */}
                        {childRun && isExpanded && (
                          <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3 rounded space-y-3">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                <span>{(childRun.durationMs / 1000).toFixed(2)}s</span>
                                <span aria-hidden="true">·</span>
                                <span>{childRun.executedQueries.length} queries</span>
                                <span aria-hidden="true">·</span>
                                <span>{childRun.sources.length} sources</span>
                              </div>
                              <button
                                type="button"
                                onClick={() => onSelectRun(childRun.id)}
                                className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline whitespace-nowrap"
                              >
                                Open full run inspector
                                <ArrowUpRight className="w-3.5 h-3.5" />
                              </button>
                            </div>

                            {childRun.executedQueries.length > 0 && (
                              <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
                                Executed: {childRun.executedQueries.join(' · ')}
                              </div>
                            )}

                            <JsonViewer
                              data={childRun.structuredOutput}
                              title="Follow-up Structured Output"
                              maxHeightClass="max-h-60"
                              searchable={false}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Newly Discovered Terminology, Concepts & References */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Newly Discovered Terminology
                </h3>
                {run.discoveries.terminology.length === 0 ? (
                  <p className="text-xs text-slate-500">No specialized terminology extracted.</p>
                ) : (
                  <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                    {run.discoveries.terminology.map((item, idx) => (
                      <div key={idx} className="py-2 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {item.term}
                            <span className="ml-2 font-mono text-[11px] font-normal text-slate-400">
                              {item.category}
                            </span>
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              onPivotTermToPrompt(
                                `Explain ${item.term} in technical detail, including latest specifications and production trade-offs.`
                              )
                            }
                            className="text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:underline whitespace-nowrap"
                          >
                            Pivot
                          </button>
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-400 leading-snug">
                          <Aglc4LinkedText text={item.definition} sources={aglc4ContextSources} />
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-4">
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Emerging Concepts
                  </h3>
                  {run.discoveries.concepts.length === 0 ? (
                    <p className="text-xs text-slate-500">No new concepts extracted.</p>
                  ) : (
                    <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                      {run.discoveries.concepts.map((c, idx) => (
                        <div key={idx} className="py-2">
                          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {c.name}
                          </p>
                          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 leading-snug">
                            <Aglc4LinkedText text={c.summary} sources={aglc4ContextSources} />
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Discovered External References
                  </h3>
                  {run.discoveries.references.length === 0 ? (
                    <p className="text-xs text-slate-500">No external papers, RFCs, or specs identified.</p>
                  ) : (
                    <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                      {run.discoveries.references.map((ref, idx) => (
                        <div key={idx} className="py-2">
                          <p className="text-xs font-medium text-slate-900 dark:text-slate-100">
                            <Aglc4LinkedText text={ref.title} sources={aglc4ContextSources} />{' '}
                            {ref.identifier && (
                              <span className="font-mono text-[11px] text-slate-500">
                                (
                                <Aglc4LinkedText
                                  text={ref.identifier}
                                  sources={aglc4ContextSources}
                                />
                                )
                              </span>
                            )}
                          </p>
                          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                            <Aglc4LinkedText text={ref.context} sources={aglc4ContextSources} />
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 5: COMPLETE RAW API REQUEST & RESPONSE INSPECTOR + STAGE BENCHMARKS */}
        {run && activeTab === 'raw' && (
          <div className="space-y-5">
            {run.stageMetrics && run.stageMetrics.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Independent Stage Performance &amp; Token Telemetry
                  </h3>
                  <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    Total {(run.durationMs / 1000).toFixed(2)}s ·{' '}
                    {run.stageMetrics
                      .reduce((sum, m) => sum + m.totalTokens, 0)
                      .toLocaleString()}{' '}
                    tokens
                  </span>
                </div>
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-slate-500 dark:text-slate-400">
                        <th className="py-1.5 px-3 font-medium">Stage</th>
                        <th className="py-1.5 px-3 font-medium">Status</th>
                        <th className="py-1.5 px-3 font-medium">Actual Model</th>
                        <th className="py-1.5 px-3 font-medium text-right">Time</th>
                        <th className="py-1.5 px-3 font-medium text-right">Prompt / Out / Total Tok</th>
                        <th className="py-1.5 px-3 font-medium text-right">Q / Src</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800 font-mono tabular-nums text-[11px]">
                      {run.stageMetrics.map((m) => (
                        <tr key={m.stageId} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40">
                          <td className="py-2 px-3 font-sans text-xs text-slate-900 dark:text-slate-100">
                            {m.stageLabel}
                            {m.skipReason && (
                              <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                                {m.skipReason}
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 whitespace-nowrap">
                            <span
                              className={
                                m.status === 'completed'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : m.status === 'failed'
                                  ? 'text-red-600 dark:text-red-400 font-semibold'
                                  : m.status === 'skipped_fail_fast'
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-slate-500 dark:text-slate-400'
                              }
                            >
                              {m.status}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                            {m.model}
                          </td>
                          <td className="py-2 px-3 text-right text-slate-700 dark:text-slate-300 whitespace-nowrap">
                            {m.durationMs}ms
                          </td>
                          <td className="py-2 px-3 text-right text-slate-700 dark:text-slate-300 whitespace-nowrap">
                            {m.promptTokens.toLocaleString()} / {m.candidateTokens.toLocaleString()} /{' '}
                            {m.totalTokens.toLocaleString()}
                          </td>
                          <td className="py-2 px-3 text-right text-slate-600 dark:text-slate-400 whitespace-nowrap">
                            {m.executedQueriesCount} / {m.sourcesRetrievedCount}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {run.rawApiCalls.map((call, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setRawStageIdx(idx)}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded border transition-colors whitespace-nowrap ${
                      safeStageIdx === idx
                        ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 text-blue-700 dark:text-blue-400'
                        : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {call.stage}
                  </button>
                ))}
              </div>

              <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded">
                {(['both', 'request', 'response'] as const).map((dir) => (
                  <button
                    key={dir}
                    type="button"
                    onClick={() => setRawDirection(dir)}
                    className={`px-2.5 py-1 text-[11px] font-medium capitalize rounded transition-colors ${
                      rawDirection === dir
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {dir}
                  </button>
                ))}
              </div>
            </div>

            {activeStage && (
              <div className="space-y-4">
                <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  Model: {activeStage.model} · Elapsed: {(activeStage.durationMs / 1000).toFixed(2)}s
                  {activeStage.usageMetadata?.totalTokenCount !== undefined && (
                    <>
                      {' · '}
                      Tokens: {activeStage.usageMetadata.promptTokenCount ?? 0} in /{' '}
                      {activeStage.usageMetadata.candidatesTokenCount ?? 0} out /{' '}
                      {activeStage.usageMetadata.totalTokenCount} total
                    </>
                  )}
                </div>

                {(rawDirection === 'both' || rawDirection === 'request') && (
                  <JsonViewer
                    data={activeStage.request}
                    title={`Raw API Request — ${activeStage.stage}`}
                    maxHeightClass={rawDirection === 'both' ? 'max-h-[280px]' : 'max-h-[580px]'}
                  />
                )}

                {(rawDirection === 'both' || rawDirection === 'response') && (
                  <JsonViewer
                    data={activeStage.response}
                    title={`Raw API Response — ${activeStage.stage}`}
                    maxHeightClass={rawDirection === 'both' ? 'max-h-[380px]' : 'max-h-[580px]'}
                  />
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
