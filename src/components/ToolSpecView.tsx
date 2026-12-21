import React, { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Download, Link2, Play, Terminal } from 'lucide-react';
import { JsonViewer } from './JsonViewer.tsx';
import {
  buildDefaultToolArguments,
  compileGeminiFunctionDeclaration,
  compileHttpSnippet,
  compileMcpToolSpec,
  compileOpenApiJson,
  compileOpenApiYaml,
  computeClientFingerprint,
} from '../lib/toolCompiler.ts';
import type {
  CompactLlmEnvelope,
  GroundingIntegrityReport,
  SearchRunConfig,
  SearchRunRecord,
  StageBenchmarkMetric,
  ToolResponseMode,
} from '../types/search.ts';

interface ToolSpecViewProps {
  config: SearchRunConfig;
  onChangeConfig: (next: SearchRunConfig) => void;
  getAuthHeaders: () => Promise<Record<string, string>>;
  onToolRunCompleted: (run: SearchRunRecord) => void;
}

export function ToolSpecView({
  config,
  onChangeConfig,
  getAuthHeaders,
  onToolRunCompleted,
}: ToolSpecViewProps) {
  const [specFormat, setSpecFormat] = useState<
    'openapi-yaml' | 'openapi-json' | 'mcp' | 'gemini' | 'http'
  >('openapi-yaml');
  const [copiedSpec, setCopiedSpec] = useState(false);
  const [copiedSpecUrl, setCopiedSpecUrl] = useState(false);
  const [responseMode, setResponseMode] = useState<ToolResponseMode>('compact');

  const [simArgsText, setSimArgsText] = useState(() =>
    JSON.stringify(buildDefaultToolArguments(config), null, 2)
  );
  const [simArgsError, setSimArgsError] = useState<string | null>(null);
  const [isInvoking, setIsInvoking] = useState(false);
  const [invokeError, setInvokeError] = useState<string | null>(null);
  const [simResult, setSimResult] = useState<{
    responseMode: ToolResponseMode;
    llmEnvelope: CompactLlmEnvelope;
    groundingIntegrity?: GroundingIntegrityReport;
    stageMetrics?: StageBenchmarkMetric[];
    tokenEstimates: SearchRunRecord['tokenEstimates'];
    durationMs: number;
    fullPayload?: unknown;
  } | null>(null);

  const fingerprint = useMemo(() => computeClientFingerprint(config), [config]);
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://your-app-url';

  const compiledSpec = useMemo(() => {
    if (specFormat === 'openapi-yaml') return compileOpenApiYaml(config, origin);
    if (specFormat === 'openapi-json') return compileOpenApiJson(config, origin);
    if (specFormat === 'gemini') return compileGeminiFunctionDeclaration(config);
    if (specFormat === 'mcp') return compileMcpToolSpec(config);
    return compileHttpSnippet(config, origin);
  }, [config, specFormat, origin]);

  useEffect(() => {
    setSimArgsText(JSON.stringify(buildDefaultToolArguments(config), null, 2));
    setSimArgsError(null);
  }, [config.toolName, config.prompt, config.searchDepth, config.recencyWindow]);

  const handleCopySpec = async () => {
    try {
      await navigator.clipboard.writeText(compiledSpec);
      setCopiedSpec(true);
      setTimeout(() => setCopiedSpec(false), 1500);
    } catch {
      // ignore
    }
  };

  const liveOpenApiUrl =
    specFormat === 'openapi-json' ? `${origin}/api/openapi.json` : `${origin}/api/openapi.yaml`;

  const handleCopyLiveSpecUrl = async () => {
    try {
      await navigator.clipboard.writeText(liveOpenApiUrl);
      setCopiedSpecUrl(true);
      setTimeout(() => setCopiedSpecUrl(false), 1500);
    } catch {
      // ignore
    }
  };

  const handleDownloadSpec = () => {
    const ext =
      specFormat === 'openapi-yaml'
        ? 'yaml'
        : specFormat === 'http'
          ? 'sh'
          : 'json';
    const mime =
      specFormat === 'openapi-yaml'
        ? 'application/yaml;charset=utf-8'
        : specFormat === 'http'
          ? 'text/plain;charset=utf-8'
          : 'application/json;charset=utf-8';
    const blob = new Blob([compiledSpec], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${config.toolName || 'search_tool'}_${specFormat}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleInvokeTool = async () => {
    setInvokeError(null);
    let parsedArgs: Record<string, unknown>;
    try {
      parsedArgs = JSON.parse(simArgsText);
      if (!parsedArgs || typeof parsedArgs !== 'object' || Array.isArray(parsedArgs)) {
        setSimArgsError('Tool arguments must be a JSON object.');
        return;
      }
      setSimArgsError(null);
    } catch (err: any) {
      setSimArgsError(err?.message || 'Invalid JSON arguments.');
      return;
    }

    setIsInvoking(true);
    const startedAt = Date.now();
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/tools/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          responseMode,
          arguments: parsedArgs,
          baseConfig: config,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Tool execution failed.');
      }
      setSimResult({
        responseMode: data.responseMode || responseMode,
        llmEnvelope: data.llmEnvelope,
        groundingIntegrity: data.groundingIntegrity,
        stageMetrics: data.stageMetrics,
        tokenEstimates: data.tokenEstimates,
        durationMs: data.run?.durationMs || Date.now() - startedAt,
        fullPayload: data,
      });
      if (data.run) {
        onToolRunCompleted(data.run);
      }
    } catch (err: any) {
      setInvokeError(err?.message || 'Failed to invoke tool endpoint.');
    } finally {
      setIsInvoking(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800 bg-white dark:bg-slate-950 overflow-hidden">
      {/* Left: Tool Contract Identity & Compiled Definitions */}
      <div className="flex flex-col min-h-0 overflow-y-auto p-5 space-y-5">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            LLM Tool Contract &amp; Schema Compiler
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Exports your active prompt template, domain constraints, and output schema into deterministic LLM and MCP tool definitions.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Tool Function Name
            </label>
            <input
              type="text"
              value={config.toolName}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  toolName: e.target.value.replace(/[^a-zA-Z0-9_-]/g, '_'),
                })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Contract Fingerprint
            </label>
            <div className="px-2.5 py-1.5 text-xs font-mono tabular-nums bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 rounded text-slate-700 dark:text-slate-300">
              sha-fnv:{fingerprint}
            </div>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
            Tool Description (shown to calling LLM)
          </label>
          <textarea
            rows={2}
            value={config.toolDescription}
            onChange={(e) => onChangeConfig({ ...config, toolDescription: e.target.value })}
            className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200"
          />
        </div>

        <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex flex-wrap p-0.5 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded">
              {(
                [
                  { id: 'openapi-yaml', label: 'OpenAPI 3.0 YAML' },
                  { id: 'openapi-json', label: 'OpenAPI 3.0 JSON' },
                  { id: 'mcp', label: 'MCP Tool' },
                  { id: 'gemini', label: 'Gemini Fn' },
                  { id: 'http', label: 'HTTP cURL' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSpecFormat(item.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    specFormat === item.id
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopySpec}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-900 whitespace-nowrap"
              >
                {copiedSpec ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handleDownloadSpec}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-900 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Download
              </button>
            </div>
          </div>

          {(specFormat === 'openapi-yaml' || specFormat === 'openapi-json') && (
            <div className="px-3 py-2 border border-slate-200 dark:border-slate-800 rounded bg-slate-50/70 dark:bg-slate-900/40 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400">
              <span>
                Exposes <code className="font-mono">/api/tools/execute</code> (compact &amp; full-debug),{' '}
                <code className="font-mono">/api/search/followup</code>,{' '}
                <code className="font-mono">/api/search/verify-url</code>,{' '}
                <code className="font-mono">/api/search/benchmark</code>, and{' '}
                <code className="font-mono">/api/docs/llm</code>.
              </span>
              <button
                type="button"
                onClick={handleCopyLiveSpecUrl}
                className="inline-flex items-center gap-1 font-mono text-blue-700 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
              >
                {copiedSpecUrl ? <Check className="w-3 h-3 text-emerald-600" /> : <Link2 className="w-3 h-3" />}
                {copiedSpecUrl ? 'Spec URL Copied' : `Copy ${specFormat === 'openapi-json' ? '/api/openapi.json' : '/api/openapi.yaml'}`}
              </button>
            </div>
          )}

          <JsonViewer
            data={compiledSpec}
            title={
              specFormat === 'openapi-yaml'
                ? 'OpenAPI 3.0.3 Schema (YAML — Agent Studio Ready)'
                : specFormat === 'openapi-json'
                  ? 'OpenAPI 3.0.3 Schema (JSON)'
                  : specFormat === 'mcp'
                    ? 'MCP tools/list Definition'
                    : specFormat === 'gemini'
                      ? 'Gemini FunctionDeclaration JSON'
                      : 'Live REST Endpoint Invocation'
            }
            maxHeightClass="max-h-[440px]"
          />
        </div>
      </div>

      {/* Right: Live LLM Tool-Call Simulator */}
      <div className="flex flex-col min-h-0 overflow-y-auto p-5 space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 inline-flex items-center gap-1.5">
              <Terminal className="w-4 h-4 text-slate-500" />
              Live LLM Tool-Call Simulator
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Test calling <code className="font-mono">POST /api/tools/execute</code> with structured arguments exactly as an autonomous LLM invokes a tool.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded">
              {(['compact', 'full'] as ToolResponseMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setResponseMode(mode)}
                  className={`px-2 py-1 text-[11px] font-medium rounded transition-colors ${
                    responseMode === mode
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {mode === 'compact' ? 'Compact' : 'Full Debug'}
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={isInvoking}
              onClick={handleInvokeTool}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded transition-colors whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              {isInvoking ? 'Executing...' : 'Invoke Tool'}
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Incoming LLM Tool Call Arguments (JSON)
            </label>
            <button
              type="button"
              onClick={() => {
                setSimArgsText(JSON.stringify(buildDefaultToolArguments(config), null, 2));
                setSimArgsError(null);
              }}
              className="text-[11px] text-blue-700 dark:text-blue-400 hover:underline"
            >
              Reset from composer
            </button>
          </div>
          <textarea
            rows={9}
            value={simArgsText}
            onChange={(e) => setSimArgsText(e.target.value)}
            spellCheck={false}
            className="w-full p-3 text-xs font-mono leading-5 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
          />
          {simArgsError && (
            <p className="text-xs font-mono text-red-600 dark:text-red-400">{simArgsError}</p>
          )}
        </div>

        {invokeError && (
          <div className="p-3 border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 rounded text-xs text-red-700 dark:text-red-300">
            {invokeError}
          </div>
        )}

        {simResult ? (
          <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
              <span className="text-emerald-700 dark:text-emerald-400 font-medium">200 OK</span>
              <span aria-hidden="true">·</span>
              <span>mode: {simResult.responseMode}</span>
              {simResult.groundingIntegrity && (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    className={
                      simResult.groundingIntegrity.status === 'grounding_failed' ||
                      simResult.groundingIntegrity.status === 'custom_api_failed'
                        ? 'text-red-600 dark:text-red-400 font-semibold'
                        : 'text-emerald-700 dark:text-emerald-400'
                    }
                  >
                    {simResult.groundingIntegrity.status}
                  </span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>{(simResult.durationMs / 1000).toFixed(2)}s</span>
              <span aria-hidden="true">·</span>
              <span>~{simResult.tokenEstimates.compactLlmTokens} LLM tok</span>
            </div>

            <JsonViewer
              data={
                simResult.responseMode === 'full' ? simResult.fullPayload : simResult.llmEnvelope
              }
              title={
                simResult.responseMode === 'full'
                  ? 'Full-Debug HTTP Response Payload'
                  : 'Compact Tool Response Returned to Calling LLM'
              }
              maxHeightClass="max-h-[420px]"
            />
          </div>
        ) : (
          <div className="p-6 border border-dashed border-slate-200 dark:border-slate-800 rounded text-center text-xs text-slate-500 dark:text-slate-400">
            Click <strong>Invoke Tool</strong> to execute the endpoint and inspect the compact or full-debug JSON payload returned to a calling LLM.
          </div>
        )}
      </div>
    </div>
  );
}
