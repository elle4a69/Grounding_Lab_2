import React, { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Plug,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { createDefaultCustomApiConfig } from '../lib/defaults.ts';
import type {
  CustomApiAdapterConfig,
  CustomApiAuthMode,
  CustomApiServerStatus,
  CustomApiToolDef,
  CustomApiToolParam,
} from '../types/search.ts';

interface CustomApiAdapterPanelProps {
  value: CustomApiAdapterConfig;
  disabled?: boolean;
  onChange: (next: CustomApiAdapterConfig) => void;
}

export function CustomApiAdapterPanel({
  value,
  disabled = false,
  onChange,
}: CustomApiAdapterPanelProps) {
  const [open, setOpen] = useState(value.enabled);
  const [expandedToolIds, setExpandedToolIds] = useState<Record<string, boolean>>({});
  const [serverStatus, setServerStatus] = useState<CustomApiServerStatus | null>(null);

  useEffect(() => {
    if (value.enabled) {
      setOpen(true);
    }
  }, [value.enabled]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/custom-api/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data) setServerStatus(data as CustomApiServerStatus);
      })
      .catch(() => {
        // non-fatal
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const updateTool = (idx: number, nextTool: CustomApiToolDef) => {
    const nextTools = [...value.tools];
    nextTools[idx] = nextTool;
    onChange({ ...value, tools: nextTools });
  };

  const removeTool = (idx: number) => {
    onChange({ ...value, tools: value.tools.filter((_, i) => i !== idx) });
  };

  const addTool = () => {
    const newId = `tool_${Date.now()}`;
    const nextTool: CustomApiToolDef = {
      id: newId,
      name: `custom_search_${value.tools.length + 1}`,
      description: 'Search records via custom API endpoint.',
      method: 'GET',
      path: '/search',
      parameters: [
        {
          name: 'query',
          type: 'string',
          description: 'Search query expression.',
          required: true,
        },
      ],
    };
    onChange({ ...value, enabled: true, tools: [...value.tools, nextTool] });
    setExpandedToolIds((prev) => ({ ...prev, [newId]: true }));
  };

  const updateParam = (toolIdx: number, paramIdx: number, nextParam: CustomApiToolParam) => {
    const tool = value.tools[toolIdx];
    const nextParams = [...tool.parameters];
    nextParams[paramIdx] = nextParam;
    updateTool(toolIdx, { ...tool, parameters: nextParams });
  };

  const addParam = (toolIdx: number) => {
    const tool = value.tools[toolIdx];
    updateTool(toolIdx, {
      ...tool,
      parameters: [
        ...tool.parameters,
        {
          name: `param_${tool.parameters.length + 1}`,
          type: 'string',
          description: 'Filter or query parameter.',
          required: false,
        },
      ],
    });
  };

  const removeParam = (toolIdx: number, paramIdx: number) => {
    const tool = value.tools[toolIdx];
    updateTool(toolIdx, {
      ...tool,
      parameters: tool.parameters.filter((_, i) => i !== paramIdx),
    });
  };

  return (
    <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex items-center justify-between w-full text-left text-xs font-semibold text-slate-800 dark:text-slate-200 py-1 gap-2"
      >
        <span className="inline-flex items-center gap-1.5 min-w-0">
          {open ? (
            <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          )}
          <Plug className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          <span className="truncate">Custom API Tool Adapter (Function Calling)</span>
        </span>
        <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500 shrink-0">
          {value.enabled ? `${value.executionMode} · ${value.tools.length} tools` : 'disabled'}
        </span>
      </button>

      {open && (
        <div className="mt-3 space-y-3.5">
          {/* Enable + Execution Mode + Server Adapter Status */}
          <div className="p-2.5 border border-slate-200 dark:border-slate-800 rounded bg-slate-50/70 dark:bg-slate-900/40 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer select-none">
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={value.enabled}
                  onChange={(e) => onChange({ ...value, enabled: e.target.checked })}
                  className="rounded border-slate-300 dark:border-slate-700 text-blue-600 focus:ring-blue-600"
                />
                Enable Custom API Function Calling
              </label>

              <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded">
                <button
                  type="button"
                  disabled={disabled || !value.enabled}
                  onClick={() => onChange({ ...value, executionMode: 'dry-run' })}
                  className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                    value.executionMode === 'dry-run'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  } disabled:opacity-40`}
                >
                  Dry-Run (Inspect Queries)
                </button>
                <button
                  type="button"
                  disabled={disabled || !value.enabled || !serverStatus?.configured}
                  title={
                    serverStatus?.configured
                      ? `Execute live HTTP calls against ${serverStatus.host}`
                      : 'Configure CUSTOM_LEGAL_API_BASE_URL in Settings > Secrets to enable Live mode'
                  }
                  onClick={() => onChange({ ...value, executionMode: 'live' })}
                  className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                    value.executionMode === 'live'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  } disabled:opacity-40`}
                >
                  Live API
                </button>
              </div>
            </div>

            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 leading-relaxed">
              {serverStatus?.validationError ? (
                <span className="text-red-600 dark:text-red-400">
                  Server env error: {serverStatus.validationError}
                </span>
              ) : serverStatus?.configured ? (
                <span>
                  Server endpoint:{' '}
                  <strong className="text-slate-700 dark:text-slate-200">
                    {serverStatus.host}
                    {serverStatus.basePath && serverStatus.basePath !== '/'
                      ? serverStatus.basePath
                      : ''}
                  </strong>{' '}
                  · Env Auth:{' '}
                  {serverStatus.hasApiKey
                    ? `${serverStatus.effectiveAuthScheme || serverStatus.authHeader} (len=${serverStatus.keyLength ?? '?'}, prefix=${serverStatus.keyPrefix ?? 'n/a'}…)`
                    : 'none (no CUSTOM_LEGAL_API_KEY set)'}
                  {typeof serverStatus.defaultTimeoutMs === 'number'
                    ? ` · Default timeout: ${Math.round(serverStatus.defaultTimeoutMs / 1000)}s`
                    : ''}
                </span>
              ) : (
                <span>
                  Server endpoint not configured — Dry-Run captures every Gemini function call &amp; query term. Add{' '}
                  <code className="text-slate-700 dark:text-slate-300">CUSTOM_LEGAL_API_BASE_URL</code> and{' '}
                  <code className="text-slate-700 dark:text-slate-300">CUSTOM_LEGAL_API_KEY</code> in{' '}
                  <strong className="text-slate-700 dark:text-slate-200">Settings &gt; Secrets</strong> for live calls.
                </span>
              )}
            </div>

            {value.enabled && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div>
                  <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-1">
                    Auth Header Mode
                  </label>
                  <select
                    disabled={disabled}
                    value={value.authMode || 'env'}
                    onChange={(e) =>
                      onChange({ ...value, authMode: e.target.value as CustomApiAuthMode })
                    }
                    className="w-full px-2 py-1 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200"
                  >
                    <option value="env">Env Default</option>
                    <option value="x-api-key">X-API-Key (Raw)</option>
                    <option value="bearer">Authorization: Bearer</option>
                    <option value="both">Both (X-API-Key + Bearer)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-1">
                    Request Timeout (sec)
                  </label>
                  <input
                    type="number"
                    min={2}
                    max={120}
                    disabled={disabled}
                    value={Math.round((value.timeoutMs ?? 30_000) / 1000)}
                    onChange={(e) => {
                      const sec = Math.max(2, Math.min(120, Number(e.target.value) || 30));
                      onChange({ ...value, timeoutMs: sec * 1000 });
                    }}
                    className="w-full px-2 py-1 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-1">
                    Max Live Rounds
                  </label>
                  <select
                    disabled={disabled || value.executionMode !== 'live'}
                    value={value.maxToolRounds}
                    onChange={(e) =>
                      onChange({ ...value, maxToolRounds: Number(e.target.value) || 3 })
                    }
                    className="w-full px-2 py-1 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200 disabled:opacity-50"
                  >
                    <option value={1}>1 round</option>
                    <option value={2}>2 rounds</option>
                    <option value={3}>3 rounds</option>
                    <option value={4}>4 rounds</option>
                  </select>
                </div>
              </div>
            )}
          </div>

          {/* Query Grammar & Search Logic Instructions */}
          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Query Grammar &amp; Search Logic Rules (sent to Gemini)
            </label>
            <textarea
              rows={3}
              disabled={disabled || !value.enabled}
              value={value.queryGrammarNotes}
              onChange={(e) => onChange({ ...value, queryGrammarNotes: e.target.value })}
              placeholder="Teach Gemini your API's Boolean operators, proximity syntax, jurisdiction codes, and adverse-authority rules..."
              className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200 focus:outline-none focus:border-blue-600 disabled:opacity-50"
            />
          </div>

          {/* Declared API Tools */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                Declared API Tools ({value.tools.length})
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onChange(createDefaultCustomApiConfig(true))}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                >
                  <RotateCcw className="w-3 h-3" />
                  Legal Presets
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={addTool}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300"
                >
                  <Plus className="w-3 h-3" />
                  Add Tool
                </button>
              </div>
            </div>

            {value.tools.map((tool, toolIdx) => {
              const isExpanded = Boolean(expandedToolIds[tool.id]);
              return (
                <div
                  key={tool.id}
                  className="border border-slate-200 dark:border-slate-800 rounded bg-slate-50/50 dark:bg-slate-900/30 p-2.5 space-y-2"
                >
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedToolIds((prev) => ({ ...prev, [tool.id]: !isExpanded }))
                      }
                      className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 shrink-0"
                      aria-label="Toggle tool parameters"
                    >
                      {isExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </button>

                    <input
                      type="text"
                      value={tool.name}
                      onChange={(e) => updateTool(toolIdx, { ...tool, name: e.target.value })}
                      placeholder="tool_name"
                      className="w-36 px-2 py-1 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100"
                    />

                    <select
                      value={tool.method}
                      onChange={(e) =>
                        updateTool(toolIdx, {
                          ...tool,
                          method: e.target.value === 'POST' ? 'POST' : 'GET',
                        })
                      }
                      className="px-1.5 py-1 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200"
                    >
                      <option value="GET">GET</option>
                      <option value="POST">POST</option>
                    </select>

                    <input
                      type="text"
                      value={tool.path}
                      onChange={(e) => updateTool(toolIdx, { ...tool, path: e.target.value })}
                      placeholder="/v1/cases/search"
                      className="flex-1 min-w-0 px-2 py-1 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-700 dark:text-slate-300"
                    />

                    <button
                      type="button"
                      onClick={() => removeTool(toolIdx)}
                      className="p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400 shrink-0"
                      aria-label="Remove tool"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <input
                    type="text"
                    value={tool.description}
                    onChange={(e) => updateTool(toolIdx, { ...tool, description: e.target.value })}
                    placeholder="When should Gemini call this tool?"
                    className="w-full px-2 py-1 text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-700 dark:text-slate-300"
                  />

                  {isExpanded && (
                    <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          Parameters ({tool.parameters.length})
                        </span>
                        <button
                          type="button"
                          onClick={() => addParam(toolIdx)}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 dark:text-blue-400"
                        >
                          <Plus className="w-3 h-3" />
                          Add Param
                        </button>
                      </div>

                      {tool.parameters.map((param, paramIdx) => (
                        <div
                          key={`${tool.id}_p_${paramIdx}`}
                          className="p-2 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded space-y-1.5"
                        >
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={param.name}
                              onChange={(e) =>
                                updateParam(toolIdx, paramIdx, { ...param, name: e.target.value })
                              }
                              placeholder="param_name"
                              className="flex-1 px-2 py-1 text-[11px] font-mono bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100"
                            />
                            <select
                              value={param.type}
                              onChange={(e) =>
                                updateParam(toolIdx, paramIdx, {
                                  ...param,
                                  type: e.target.value as CustomApiToolParam['type'],
                                })
                              }
                              className="px-1.5 py-1 text-[11px] font-mono bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200"
                            >
                              <option value="string">string</option>
                              <option value="number">number</option>
                              <option value="boolean">boolean</option>
                              <option value="array">string[]</option>
                            </select>
                            <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-400">
                              <input
                                type="checkbox"
                                checked={param.required}
                                onChange={(e) =>
                                  updateParam(toolIdx, paramIdx, {
                                    ...param,
                                    required: e.target.checked,
                                  })
                                }
                              />
                              Req
                            </label>
                            <button
                              type="button"
                              onClick={() => removeParam(toolIdx, paramIdx)}
                              className="p-1 text-slate-400 hover:text-red-600"
                              aria-label="Remove parameter"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                          <input
                            type="text"
                            value={param.description}
                            onChange={(e) =>
                              updateParam(toolIdx, paramIdx, {
                                ...param,
                                description: e.target.value,
                              })
                            }
                            placeholder="Parameter syntax or legal value instructions for Gemini..."
                            className="w-full px-2 py-1 text-[11px] bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-700 dark:text-slate-300"
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
