import React, { useEffect, useMemo, useState } from 'react';
import {
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  Layers,
  Play,
  Plus,
  Repeat,
  Trash2,
} from 'lucide-react';
import {
  createDefaultCustomApiConfig,
  DEFAULT_PIPELINE_STAGES,
  extractPromptVariables,
  fieldsToJsonSchema,
  jsonSchemaToFields,
} from '../lib/defaults.ts';
import { computeClientFingerprint } from '../lib/toolCompiler.ts';
import { CustomApiAdapterPanel } from './CustomApiAdapterPanel.tsx';
import type {
  AnalysisModelId,
  PipelineStageToggles,
  RecencyWindow,
  SchemaFieldDef,
  SchemaStrategy,
  SearchDepthMode,
  SearchModelId,
  SearchRunConfig,
  ThinkingLevelChoice,
} from '../types/search.ts';

interface RequestComposerProps {
  config: SearchRunConfig;
  onChange: (next: SearchRunConfig) => void;
  onRunSearch: () => void;
  onRunRepeatability: () => void;
  onSaveAsPlaybook: () => void;
  isRunning: boolean;
  isBenchmarking: boolean;
}

const ANALYSIS_MODELS: Array<{ id: AnalysisModelId; label: string }> = [
  { id: 'gemini-3.1-flash-lite', label: 'gemini-3.1-flash-lite' },
  { id: 'gemini-4-hydrogen', label: 'gemini-4-hydrogen' },
  { id: 'gemini-4-neon', label: 'gemini-4-neon (Paid)' },
  { id: 'gemini-4-carbon', label: 'gemini-4-carbon (Paid)' },
];

const SEARCH_MODELS: Array<{ id: SearchModelId; label: string; note: string }> = [
  { id: 'gemini-4-hydrogen', label: 'gemini-4-hydrogen', note: 'Fast grounded search (Default)' },
  { id: 'gemini-4-neon', label: 'gemini-4-neon', note: 'Complex reasoning & synthesis (Paid)' },
  { id: 'gemini-4-carbon', label: 'gemini-4-carbon', note: 'Deepest verification (Paid)' },
  { id: 'gemini-3.1-flash-lite', label: 'gemini-3.1-flash-lite', note: 'Ultra-low latency' },
  {
    id: 'deep-research-preview-04-2026',
    label: 'deep-research-preview-04-2026',
    note: 'Multi-step Deep Research agent (Paid)',
  },
];

export function RequestComposer({
  config,
  onChange,
  onRunSearch,
  onRunRepeatability,
  onSaveAsPlaybook,
  isRunning,
  isBenchmarking,
}: RequestComposerProps) {
  const [schemaTab, setSchemaTab] = useState<'visual' | 'raw'>('visual');
  const [rawSchemaText, setRawSchemaText] = useState(() =>
    JSON.stringify(config.responseSchema, null, 2)
  );
  const [rawSchemaError, setRawSchemaError] = useState<string | null>(null);
  const [constraintsOpen, setConstraintsOpen] = useState(false);
  const [newUrlInput, setNewUrlInput] = useState('');
  const [newRubricInput, setNewRubricInput] = useState('');

  const detectedVars = useMemo(() => extractPromptVariables(config.prompt), [config.prompt]);
  const fields = useMemo(() => jsonSchemaToFields(config.responseSchema), [config.responseSchema]);
  const fingerprint = useMemo(() => computeClientFingerprint(config), [config]);

  useEffect(() => {
    if (schemaTab === 'visual') {
      setRawSchemaText(JSON.stringify(config.responseSchema, null, 2));
      setRawSchemaError(null);
    }
  }, [config.responseSchema, schemaTab]);

  const updateFields = (nextFields: SchemaFieldDef[]) => {
    onChange({
      ...config,
      responseSchema: fieldsToJsonSchema(nextFields),
    });
  };

  const handleRawSchemaChange = (val: string) => {
    setRawSchemaText(val);
    try {
      const parsed = JSON.parse(val);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setRawSchemaError('Schema root must be a JSON object.');
        return;
      }
      setRawSchemaError(null);
      onChange({ ...config, responseSchema: parsed });
    } catch (err: any) {
      setRawSchemaError(err?.message || 'Invalid JSON syntax.');
    }
  };

  const isDeepResearch = config.model === 'deep-research-preview-04-2026';

  return (
    <section className="flex flex-col h-full min-h-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
      {/* Pane Header */}
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
            Request &amp; Schema Composer
          </h2>
          <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5 truncate">
            fingerprint {fingerprint} · {config.toolName || 'unnamed_tool'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={Boolean(rawSchemaError)}
            onClick={onSaveAsPlaybook}
            title="Save this configuration as a reusable playbook preset"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-900 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
          >
            <BookmarkPlus className="w-3.5 h-3.5" />
            Save Preset
          </button>

          <button
            type="button"
            disabled={isRunning || isBenchmarking || Boolean(rawSchemaError) || !config.prompt.trim() || isDeepResearch}
            onClick={onRunRepeatability}
            title="Execute this exact configuration twice and open the side-by-side drift diff"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-900 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
          >
            <Repeat className="w-3.5 h-3.5" />
            {isBenchmarking ? 'Testing 2x...' : 'Test 2x'}
          </button>

          <button
            type="button"
            disabled={isRunning || isBenchmarking || Boolean(rawSchemaError) || !config.prompt.trim()}
            onClick={onRunSearch}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded transition-colors whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            {isRunning ? 'Running...' : 'Run Search'}
          </button>
        </div>
      </div>

      {/* Scrollable Composer Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {/* Model & Core Execution Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label
              htmlFor="model-select"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
            >
              Grounded Search Model (Stage 1)
            </label>
            <select
              id="model-select"
              value={config.model}
              onChange={(e) =>
                onChange({ ...config, model: e.target.value as SearchModelId })
              }
              className="w-full px-2.5 py-2 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 dark:focus:border-blue-500"
            >
              {SEARCH_MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label} — {m.note}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Search Depth
            </label>
            <div className="grid grid-cols-2 p-0.5 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded">
              {(['single', 'fanout'] as SearchDepthMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  disabled={isDeepResearch}
                  onClick={() => onChange({ ...config, searchDepth: mode })}
                  className={`px-2 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    config.searchDepth === mode
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  } disabled:opacity-40`}
                >
                  {mode === 'single' ? 'Single Query' : 'Fan-Out (3x)'}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Independent Stage 2 Model Selection */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label
              htmlFor="extraction-model-select"
              className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
            >
              Extraction Model (Stage 2A)
            </label>
            <select
              id="extraction-model-select"
              value={config.extractionModel || ''}
              onChange={(e) =>
                onChange({
                  ...config,
                  extractionModel: (e.target.value || undefined) as AnalysisModelId | undefined,
                })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 dark:focus:border-blue-500"
            >
              <option value="">
                Match search model ({isDeepResearch ? 'gemini-4-hydrogen' : config.model})
              </option>
              {ANALYSIS_MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="auditing-model-select"
              className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
            >
              Auditing Model (Stages 2B–2D)
            </label>
            <select
              id="auditing-model-select"
              value={config.auditingModel || ''}
              onChange={(e) =>
                onChange({
                  ...config,
                  auditingModel: (e.target.value || undefined) as AnalysisModelId | undefined,
                })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 dark:focus:border-blue-500"
            >
              <option value="">
                Match search model ({isDeepResearch ? 'gemini-4-hydrogen' : config.model})
              </option>
              {ANALYSIS_MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Search Prompt Input */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label
              htmlFor="search-prompt"
              className="text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Search Prompt Template
            </label>
            <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
              Supports {'{{variable}}'} slots
            </span>
          </div>
          <textarea
            id="search-prompt"
            rows={4}
            value={config.prompt}
            onChange={(e) => onChange({ ...config, prompt: e.target.value })}
            placeholder="Enter a grounded search prompt or template using {{variables}}..."
            className="w-full px-3 py-2 text-sm leading-relaxed bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 dark:focus:border-blue-500 resize-y"
          />
        </div>

        {/* Auto-detected Template Variable Inputs */}
        {detectedVars.length > 0 && (
          <div className="p-3 border border-slate-200 dark:border-slate-800 rounded bg-slate-50/70 dark:bg-slate-900/40 space-y-2.5">
            <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Template Variables
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {detectedVars.map((varName) => (
                <div key={varName}>
                  <label className="block text-[11px] font-mono text-slate-500 dark:text-slate-400 mb-1">
                    {`{{${varName}}}`}
                  </label>
                  <input
                    type="text"
                    value={config.variables[varName] ?? ''}
                    onChange={(e) =>
                      onChange({
                        ...config,
                        variables: { ...config.variables, [varName]: e.target.value },
                      })
                    }
                    placeholder={`Value for ${varName}`}
                    className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 dark:focus:border-blue-500"
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Quick Toggles Row */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
          <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={config.enableGoogleSearch}
              onChange={(e) => onChange({ ...config, enableGoogleSearch: e.target.checked })}
              className="rounded border-slate-300 dark:border-slate-700 text-blue-600 focus:ring-blue-600"
            />
            Google Search
          </label>

          <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={config.enableUrlContext}
              onChange={(e) => onChange({ ...config, enableUrlContext: e.target.checked })}
              className="rounded border-slate-300 dark:border-slate-700 text-blue-600 focus:ring-blue-600"
            />
            URL Context
          </label>

          <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={config.strictCitations}
              onChange={(e) => onChange({ ...config, strictCitations: e.target.checked })}
              className="rounded border-slate-300 dark:border-slate-700 text-blue-600 focus:ring-blue-600"
            />
            Strict Citations
          </label>

          <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              disabled={isDeepResearch}
              checked={Boolean(config.customApi?.enabled)}
              onChange={(e) =>
                onChange({
                  ...config,
                  customApi: {
                    ...(config.customApi ?? createDefaultCustomApiConfig(false)),
                    enabled: e.target.checked,
                  },
                })
              }
              className="rounded border-slate-300 dark:border-slate-700 text-blue-600 focus:ring-blue-600"
            />
            Custom API Tools
          </label>
        </div>

        {/* Independent Stage 2 Pipeline Toggles */}
        <div className="p-2.5 border border-slate-200 dark:border-slate-800 rounded bg-slate-50/50 dark:bg-slate-900/30 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
              Post-Retrieval Stages (independently toggleable)
            </span>
            <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
              Fail-fast skipped on retrieval error
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {(
              [
                { key: 'structuredExtraction', label: '2A Extraction' },
                { key: 'epistemicAudit', label: '2B Epistemic' },
                { key: 'terminologyDiscovery', label: '2C Terminology' },
                { key: 'followUpGeneration', label: '2D Follow-Ups' },
              ] as Array<{ key: keyof PipelineStageToggles; label: string }>
            ).map((stage) => {
              const currentStages = { ...DEFAULT_PIPELINE_STAGES, ...(config.stages || {}) };
              return (
                <label
                  key={stage.key}
                  className="flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none"
                >
                  <input
                    type="checkbox"
                    checked={currentStages[stage.key]}
                    onChange={(e) =>
                      onChange({
                        ...config,
                        stages: {
                          ...currentStages,
                          [stage.key]: e.target.checked,
                        },
                      })
                    }
                    className="rounded border-slate-300 dark:border-slate-700 text-blue-600 focus:ring-blue-600"
                  />
                  {stage.label}
                </label>
              );
            })}
          </div>
        </div>

        {/* Collapsible Grounding Parameters, Domain Filters & Consistency Rubric */}
        <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
          <button
            type="button"
            onClick={() => setConstraintsOpen(!constraintsOpen)}
            className="flex items-center justify-between w-full text-left text-xs font-semibold text-slate-800 dark:text-slate-200 py-1"
          >
            <span className="inline-flex items-center gap-1.5">
              {constraintsOpen ? (
                <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
              )}
              Execution Controls, Domain Filters &amp; Rubric
            </span>
            <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
              {config.schemaStrategy} · {config.recencyWindow} · {config.rubricCriteria.length} rules
            </span>
          </button>

          {constraintsOpen && (
            <div className="mt-3 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Schema Strategy
                  </label>
                  <select
                    value={config.schemaStrategy}
                    disabled={isDeepResearch || config.searchDepth === 'fanout'}
                    onChange={(e) =>
                      onChange({ ...config, schemaStrategy: e.target.value as SchemaStrategy })
                    }
                    className="w-full px-2 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200 disabled:opacity-50"
                  >
                    <option value="two-stage">Two-Stage (Rich Spans)</option>
                    <option value="native">Native Single-Call JSON</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Thinking Level
                  </label>
                  <select
                    value={config.thinkingLevel}
                    disabled={isDeepResearch}
                    onChange={(e) =>
                      onChange({
                        ...config,
                        thinkingLevel: e.target.value as ThinkingLevelChoice,
                      })
                    }
                    className="w-full px-2 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200 disabled:opacity-50"
                  >
                    <option value="auto">Auto</option>
                    <option value="LOW">LOW</option>
                    <option value="MEDIUM">MEDIUM</option>
                    <option value="HIGH">HIGH</option>
                    <option value="XHIGH">XHIGH (Hydrogen/Neon)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Recency Window
                  </label>
                  <select
                    value={config.recencyWindow}
                    onChange={(e) =>
                      onChange({ ...config, recencyWindow: e.target.value as RecencyWindow })
                    }
                    className="w-full px-2 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200"
                  >
                    <option value="any">Any time</option>
                    <option value="24h">Past 24 hours</option>
                    <option value="7d">Past 7 days</option>
                    <option value="30d">Past 30 days</option>
                    <option value="1y">Past 12 months</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  System Instruction
                </label>
                <textarea
                  rows={2}
                  value={config.systemInstruction}
                  onChange={(e) => onChange({ ...config, systemInstruction: e.target.value })}
                  className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200 focus:outline-none focus:border-blue-600"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Domain Allowlist (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={config.allowedDomains.join(', ')}
                    onChange={(e) =>
                      onChange({
                        ...config,
                        allowedDomains: e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean),
                      })
                    }
                    placeholder="arxiv.org, github.com, w3.org"
                    className="w-full px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Domain Blocklist (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={config.blockedDomains.join(', ')}
                    onChange={(e) =>
                      onChange({
                        ...config,
                        blockedDomains: e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean),
                      })
                    }
                    placeholder="medium.com, reddit.com"
                    className="w-full px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200"
                  />
                </div>
              </div>

              {/* Seed URLs for URL Context */}
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Target URLs for Deep Reading (URL Context, up to 20)
                </label>
                <div className="flex gap-2">
                  <input
                    type="url"
                    value={newUrlInput}
                    onChange={(e) => setNewUrlInput(e.target.value)}
                    placeholder="https://spec.modelcontextprotocol.io/..."
                    className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const trimmed = newUrlInput.trim();
                      if (!trimmed) return;
                      onChange({
                        ...config,
                        enableUrlContext: true,
                        seedUrls: [...config.seedUrls, trimmed].slice(0, 20),
                      });
                      setNewUrlInput('');
                    }}
                    className="px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-900 whitespace-nowrap"
                  >
                    Add URL
                  </button>
                </div>
                {config.seedUrls.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {config.seedUrls.map((url, idx) => (
                      <li
                        key={`${url}_${idx}`}
                        className="flex items-center justify-between gap-2 text-xs font-mono text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-900 px-2 py-1 rounded"
                      >
                        <span className="truncate">{url}</span>
                        <button
                          type="button"
                          onClick={() =>
                            onChange({
                              ...config,
                              seedUrls: config.seedUrls.filter((_, i) => i !== idx),
                            })
                          }
                          className="text-slate-400 hover:text-red-600 shrink-0"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Consistency Rubric Criteria */}
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Consistency Rubric Criteria
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newRubricInput}
                    onChange={(e) => setNewRubricInput(e.target.value)}
                    placeholder="e.g., Require quantitative metrics with source dates"
                    className="flex-1 px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const trimmed = newRubricInput.trim();
                      if (!trimmed) return;
                      onChange({
                        ...config,
                        rubricCriteria: [...config.rubricCriteria, trimmed],
                      });
                      setNewRubricInput('');
                    }}
                    className="px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-900 whitespace-nowrap"
                  >
                    Add Rule
                  </button>
                </div>
                {config.rubricCriteria.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {config.rubricCriteria.map((rule, idx) => (
                      <li
                        key={idx}
                        className="flex items-center justify-between gap-2 text-xs text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 rounded"
                      >
                        <span className="leading-snug">{rule}</span>
                        <button
                          type="button"
                          onClick={() =>
                            onChange({
                              ...config,
                              rubricCriteria: config.rubricCriteria.filter((_, i) => i !== idx),
                            })
                          }
                          className="text-slate-400 hover:text-red-600 shrink-0"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Custom API Function Calling Adapter */}
        <CustomApiAdapterPanel
          value={config.customApi ?? createDefaultCustomApiConfig(false)}
          disabled={isDeepResearch}
          onChange={(nextCustomApi) => onChange({ ...config, customApi: nextCustomApi })}
        />

        {/* Structured JSON Response Schema Editor */}
        <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-slate-500" />
              <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Structured JSON Response Schema
              </h3>
            </div>

            <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded">
              <button
                type="button"
                onClick={() => setSchemaTab('visual')}
                className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                  schemaTab === 'visual'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Visual Fields
              </button>
              <button
                type="button"
                onClick={() => {
                  setRawSchemaText(JSON.stringify(config.responseSchema, null, 2));
                  setSchemaTab('raw');
                }}
                className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                  schemaTab === 'raw'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Raw JSON
              </button>
            </div>
          </div>

          {schemaTab === 'visual' ? (
            <div className="space-y-2">
              {fields.map((field, idx) => (
                <div
                  key={field.id}
                  className="p-2.5 border border-slate-200 dark:border-slate-800 rounded bg-slate-50/50 dark:bg-slate-900/30 space-y-2"
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={field.name}
                      onChange={(e) => {
                        const next = [...fields];
                        next[idx] = { ...field, name: e.target.value };
                        updateFields(next);
                      }}
                      placeholder="fieldName"
                      className="flex-1 px-2 py-1 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100"
                    />
                    <select
                      value={field.type}
                      onChange={(e) => {
                        const next = [...fields];
                        next[idx] = {
                          ...field,
                          type: e.target.value as SchemaFieldDef['type'],
                        };
                        updateFields(next);
                      }}
                      className="px-2 py-1 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200"
                    >
                      <option value="string">string</option>
                      <option value="array">string[]</option>
                      <option value="number">number</option>
                      <option value="boolean">boolean</option>
                      <option value="object">object</option>
                    </select>
                    <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      <input
                        type="checkbox"
                        checked={field.required}
                        onChange={(e) => {
                          const next = [...fields];
                          next[idx] = { ...field, required: e.target.checked };
                          updateFields(next);
                        }}
                      />
                      Req
                    </label>
                    <button
                      type="button"
                      onClick={() => updateFields(fields.filter((_, i) => i !== idx))}
                      className="p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                      aria-label="Remove field"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <input
                    type="text"
                    value={field.description}
                    onChange={(e) => {
                      const next = [...fields];
                      next[idx] = { ...field, description: e.target.value };
                      updateFields(next);
                    }}
                    placeholder="Field extraction instruction for Gemini..."
                    className="w-full px-2 py-1 text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-700 dark:text-slate-300"
                  />
                </div>
              ))}

              <button
                type="button"
                onClick={() =>
                  updateFields([
                    ...fields,
                    {
                      id: `f_${Date.now()}`,
                      name: `field_${fields.length + 1}`,
                      type: 'string',
                      description: 'Extracted detail grounded in sources.',
                      required: false,
                    },
                  ])
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-dashed border-slate-300 dark:border-slate-700 rounded w-full justify-center transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Schema Field
              </button>
            </div>
          ) : (
            <div className="space-y-1.5">
              <textarea
                rows={10}
                value={rawSchemaText}
                onChange={(e) => handleRawSchemaChange(e.target.value)}
                spellCheck={false}
                className="w-full p-2.5 text-xs font-mono leading-5 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
              />
              {rawSchemaError && (
                <p className="text-xs text-red-600 dark:text-red-400 font-mono">
                  {rawSchemaError}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
