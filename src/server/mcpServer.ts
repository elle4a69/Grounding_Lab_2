import type { Response } from 'express';
import {
  createDefaultConfig,
  mergeSearchRunConfig,
  VALID_ANALYSIS_MODELS,
  VALID_SEARCH_MODELS,
} from '../lib/defaults.ts';
import {
  executeGroundedSearch,
  executeLegalDiscovery,
  verifyClaimWithUrlContext,
} from './searchEngine.ts';
import { formatGeminiError } from './gemini.ts';
import { isDatabaseConfigured } from '../db/index.ts';
import { saveSearchRunForUser } from '../db/repository.ts';
import {
  resolveWorkspacePrincipal,
  type AuthRequest,
} from '../middleware/auth.ts';
import type {
  AnalysisModelId,
  RecencyWindow,
  SearchModelId,
  SearchRunConfig,
  SearchRunRecord,
  ToolResponseMode,
} from '../types/search.ts';

const SUPPORTED_MCP_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
const DEFAULT_MCP_VERSION = '2025-03-26';

const MCP_SERVER_INFO = {
  name: 'grounding-lab',
  version: '2.1.0',
};

const VALID_RECENCY_WINDOWS: RecencyWindow[] = ['any', '24h', '7d', '30d', '1y'];

export function isSafePublicHttpUrl(
  rawUrl: string
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'A non-empty URL is required.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL format. Must be a valid http:// or https:// URL.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// and https:// URLs are permitted.' };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === 'metadata.google.internal' ||
    host.endsWith('.internal') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    /^(fc|fd|fe80)/i.test(host)
  ) {
    return {
      ok: false,
      error: 'Private, loopback, and link-local URLs are not permitted for URL verification.',
    };
  }

  return { ok: true, url: parsed.toString() };
}

export async function persistRunForRequest(
  req: AuthRequest,
  record: SearchRunRecord,
  options?: { executionModeOverride?: string; fallbackLabel?: string }
): Promise<boolean> {
  const autoPersistMachine = process.env.AUTO_PERSIST_MACHINE_RUNS !== 'false';
  const principal =
    req.user || (autoPersistMachine ? resolveWorkspacePrincipal(req, options?.fallbackLabel) : null);
  if (!principal) return false;
  if (!isDatabaseConfigured()) {
    throw new Error('PostgreSQL database is not configured; cannot persist search run.');
  }

  await saveSearchRunForUser(
    principal.uid,
    principal.email || 'machine@grounding-lab.local',
    principal.name || 'Machine Controller',
    {
      id: record.id,
      parentRunId: record.parentRunId ?? null,
      title: record.title,
      configFingerprint: record.configFingerprint,
      model: record.config.model,
      executionMode: options?.executionModeOverride || record.config.searchDepth,
      prompt: record.resolvedPrompt,
      configJson: record.config,
      resultJson: record,
      durationMs: record.durationMs,
    }
  );
  return true;
}

export const MCP_TOOL_DEFINITIONS = [
  {
    name: 'discover_legal_terms',
    description:
      'Australian common law, equity, and statutory Stage-1/Stage-3 legal discovery preset running 3x grounded fan-out (or single search) + hybrid AusLaw :9025 retrieval + Stages 2A-2D with strictDomains hard filtering, linear-time AGLC4 resolution, and deterministic citator enrichment & fail-closed citation quarantine. Compact mode returns full causesOfAction[], equitableInterests[], precedentLineage[], jurisdictionalDivergences[], equitableBarsAndDefences[], remediesAndPriorities[], statutoryOverlays[], limitationPeriods[], limitationPeriodDetails[], quarantinedCitations[], leadingAuthorities[], and coverageGaps[].',
    inputSchema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: 'Primary legal research question or issue to investigate.',
        },
        jurisdiction: {
          type: 'string',
          description:
            'Target Australian jurisdiction code ("cth", "nsw", "vic", "qld", "wa", "sa", "tas", "act", "nt") or descriptive string (e.g. "Australia — Commonwealth", "NSW", "VIC").',
        },
        claimType: {
          type: 'string',
          enum: ['auto', 'statutory', 'common_law', 'equity', 'mixed'],
          default: 'auto',
          description: 'Claim classification guiding doctrinal extraction (default "auto").',
        },
        asAtDate: {
          type: 'string',
          description: 'Optional ISO YYYY-MM-DD date for point-in-time statutory overlay verification via local AusLaw :9025 POST /v1/extract-sections.',
        },
        enableAuslawAdapter: {
          type: 'boolean',
          description:
            'Enable hybrid retrieval & live citator verification against local AusLaw :9025 API (defaults to true when AUSLAW_API_BASE_URL is configured; fails closed if explicitly true while unreachable).',
        },
        factSummary: {
          type: 'string',
          description: 'Optional pre-verified Stage-2 chronology / fact pattern used to map ELM-### predicates and generate factuallyRelevantQueries.',
        },
        searchDepth: {
          type: 'string',
          enum: ['fanout', 'single'],
          default: 'fanout',
          description: 'Use "fanout" (3x parallel grounded legs, default) or "single".',
        },
        model: {
          type: 'string',
          enum: VALID_SEARCH_MODELS,
          description: 'Optional Stage-1 search model override.',
        },
        extractionModel: {
          type: 'string',
          enum: VALID_ANALYSIS_MODELS,
          description: 'Optional Stage-2A structured extraction model override.',
        },
        auditingModel: {
          type: 'string',
          enum: VALID_ANALYSIS_MODELS,
          description: 'Optional Stage-2B/2C/2D auditing model override.',
        },
        allowedDomains: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional allowlisted domains injected via site: when strictDomains=true.',
        },
        blockedDomains: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional blocked domains excluded via -site: and stripped from sources.',
        },
        strictDomains: {
          type: 'boolean',
          default: true,
          description: 'When true (default), injects site:/-site: operators and strips blocked sources.',
        },
        recencyWindow: {
          type: 'string',
          enum: VALID_RECENCY_WINDOWS,
        },
        responseMode: {
          type: 'string',
          enum: ['compact', 'full'],
          default: 'compact',
        },
      },
      required: ['question'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      openWorldHint: true,
      idempotentHint: false,
    },
  },
  {
    name: 'grounded_search',
    description:
      'Execute a grounded Google Search returning verified structured JSON, epistemic audit signals, server-side AGLC4 resolvedCitations, full Stage-2C discoveries, and nextToolCalls.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'The grounded search query or research objective to execute.',
        },
        depth: {
          type: 'string',
          enum: ['single', 'fanout'],
          default: 'single',
          description: 'Use "single" for fast search or "fanout" for 3x parallel grounded legs.',
        },
        recencyWindow: {
          type: 'string',
          enum: VALID_RECENCY_WINDOWS,
          default: 'any',
        },
        requiredDomains: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional allowlisted domains (e.g. ["hcourt.gov.au", "legislation.gov.au", "jade.io"]).',
        },
        excludedDomains: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional blocked domains to exclude.',
        },
        strictDomains: {
          type: 'boolean',
          default: false,
          description: 'When true, injects site:/-site: constraints into Google Search queries and strips blocked sources.',
        },
        strictCitations: {
          type: 'boolean',
          default: true,
        },
        seedUrls: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional public URLs to deep-read via URL Context.',
        },
        model: {
          type: 'string',
          enum: VALID_SEARCH_MODELS,
        },
        extractionModel: {
          type: 'string',
          enum: VALID_ANALYSIS_MODELS,
        },
        auditingModel: {
          type: 'string',
          enum: VALID_ANALYSIS_MODELS,
        },
        stages: {
          type: 'object',
          properties: {
            structuredExtraction: { type: 'boolean' },
            epistemicAudit: { type: 'boolean' },
            terminologyDiscovery: { type: 'boolean' },
            followUpGeneration: { type: 'boolean' },
          },
        },
        responseMode: {
          type: 'string',
          enum: ['compact', 'full'],
          default: 'compact',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      openWorldHint: true,
      idempotentHint: false,
    },
  },
  {
    name: 'verify_url',
    description:
      'Read a public source URL using Gemini URL Context and verify whether the page content supports a specific legal or factual claim, returning status, verdict, and direct excerpt.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Public http:// or https:// URL to inspect.',
        },
        claimText: {
          type: 'string',
          description: 'Exact claim or proposition to verify against the URL.',
        },
        contextQuery: {
          type: 'string',
          description: 'Optional surrounding research context.',
        },
        model: {
          type: 'string',
          enum: VALID_ANALYSIS_MODELS,
          description: 'Optional analysis model override.',
        },
      },
      required: ['url', 'claimText'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      openWorldHint: true,
      idempotentHint: true,
    },
  },
];

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, any>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

function makeRpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown
): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

function makeToolResult(payload: unknown, isError = false) {
  return {
    content: [
      {
        type: 'text',
        text: typeof payload === 'string' ? payload : JSON.stringify(payload),
      },
    ],
    ...(typeof payload === 'object' && payload !== null ? { structuredContent: payload } : {}),
    isError,
  };
}

async function callMcpTool(
  req: AuthRequest,
  toolName: string,
  args: Record<string, any>
): Promise<ReturnType<typeof makeToolResult>> {
  if (toolName === 'discover_legal_terms') {
    const question = typeof args.question === 'string' ? args.question.trim() : '';
    if (!question) {
      return makeToolResult({ error: 'A non-empty "question" string is required.' }, true);
    }

    const searchDepth = args.searchDepth === 'single' ? 'single' : 'fanout';
    const model = VALID_SEARCH_MODELS.includes(args.model as SearchModelId)
      ? (args.model as SearchModelId)
      : undefined;
    const extractionModel = VALID_ANALYSIS_MODELS.includes(args.extractionModel as AnalysisModelId)
      ? (args.extractionModel as AnalysisModelId)
      : undefined;
    const auditingModel = VALID_ANALYSIS_MODELS.includes(args.auditingModel as AnalysisModelId)
      ? (args.auditingModel as AnalysisModelId)
      : undefined;
    const recencyWindow = VALID_RECENCY_WINDOWS.includes(args.recencyWindow)
      ? (args.recencyWindow as RecencyWindow)
      : undefined;

    const validClaimTypes = ['auto', 'statutory', 'common_law', 'equity', 'mixed'] as const;
    const claimType = validClaimTypes.includes(args.claimType) ? args.claimType : 'auto';
    const asAtDate =
      typeof args.asAtDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.asAtDate.trim())
        ? args.asAtDate.trim()
        : undefined;
    const enableAuslawAdapter =
      typeof args.enableAuslawAdapter === 'boolean' ? args.enableAuslawAdapter : undefined;

    const { discovery, run } = await executeLegalDiscovery({
      question,
      jurisdiction:
        typeof args.jurisdiction === 'string' && args.jurisdiction.trim()
          ? args.jurisdiction.trim()
          : undefined,
      claimType,
      asAtDate,
      enableAuslawAdapter,
      factSummary:
        typeof args.factSummary === 'string' && args.factSummary.trim()
          ? args.factSummary.trim()
          : undefined,
      searchDepth,
      model,
      extractionModel,
      auditingModel,
      allowedDomains: Array.isArray(args.allowedDomains) ? args.allowedDomains.map(String) : undefined,
      blockedDomains: Array.isArray(args.blockedDomains) ? args.blockedDomains.map(String) : undefined,
      strictDomains: typeof args.strictDomains === 'boolean' ? args.strictDomains : true,
      recencyWindow,
    });

    const persisted = await persistRunForRequest(req, run, {
      fallbackLabel: 'mcp:discover_legal_terms',
    });

    const mode: ToolResponseMode = args.responseMode === 'full' ? 'full' : 'compact';
    const groundingFailed =
      run.groundingIntegrity?.status === 'grounding_failed' ||
      run.groundingIntegrity?.status === 'custom_api_failed';

    return makeToolResult({
      responseMode: mode,
      persisted,
      runId: run.id,
      configFingerprint: run.configFingerprint,
      executedAt: run.createdAt,
      durationMs: run.durationMs,
      groundingStatus: groundingFailed ? 'grounding_failed' : run.llmEnvelope.groundingStatus,
      structuredData: groundingFailed ? null : discovery,
      ...discovery,
      resolvedCitations: run.resolvedCitations || [],
      discoveries: run.discoveries,
      epistemic: run.epistemic,
      sources: run.llmEnvelope.sources,
      executedQueries: run.executedQueries,
      groundingIntegrity: run.groundingIntegrity,
      stageMetrics: run.stageMetrics,
      llmEnvelope: run.llmEnvelope,
      ...(mode === 'full' ? { run } : {}),
    });
  }

  if (toolName === 'grounded_search') {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (!query) {
      return makeToolResult({ error: 'A non-empty "query" string is required.' }, true);
    }

    const baseDefaults: SearchRunConfig = {
      ...createDefaultConfig(),
      toolName: 'grounded_search',
      toolDescription: 'Execute a grounded Google Search returning verified structured JSON.',
      prompt: query,
      variables: {},
      systemInstruction:
        'Return accurate, citation-backed findings grounded strictly in retrieved sources.',
      model: 'gemini-3.1-flash-lite',
      extractionModel: 'gemini-3.1-flash-lite',
      auditingModel: 'gemini-3.1-flash-lite',
      stages: {
        structuredExtraction: true,
        epistemicAudit: true,
        terminologyDiscovery: true,
        followUpGeneration: true,
      },
      recencyWindow: 'any',
      rubricCriteria: [],
      responseSchema: {
        type: 'object',
        properties: {
          answer: { type: 'string', description: 'Direct grounded answer' },
          keyFindings: {
            type: 'array',
            items: { type: 'string' },
            description: 'Verified findings',
          },
        },
        required: ['answer', 'keyFindings'],
      },
    };

    const rawSeedUrls = Array.isArray(args.seedUrls) ? args.seedUrls.map(String) : [];
    const validatedSeedUrls: string[] = [];
    for (const rawUrl of rawSeedUrls) {
      const check = isSafePublicHttpUrl(rawUrl);
      if (!check.ok) {
        return makeToolResult(
          { error: `Invalid seedUrl (${rawUrl}): ${check.error || 'disallowed URL'}` },
          true
        );
      }
      validatedSeedUrls.push(check.url);
    }

    const config = mergeSearchRunConfig(
      {
        prompt: query,
        searchDepth: args.depth === 'fanout' ? 'fanout' : 'single',
        recencyWindow: VALID_RECENCY_WINDOWS.includes(args.recencyWindow)
          ? (args.recencyWindow as RecencyWindow)
          : 'any',
        allowedDomains: Array.isArray(args.requiredDomains) ? args.requiredDomains.map(String) : [],
        blockedDomains: Array.isArray(args.excludedDomains) ? args.excludedDomains.map(String) : [],
        strictDomains: typeof args.strictDomains === 'boolean' ? args.strictDomains : false,
        strictCitations: typeof args.strictCitations === 'boolean' ? args.strictCitations : true,
        seedUrls: validatedSeedUrls,
        enableUrlContext: validatedSeedUrls.length > 0,
        ...(args.model && VALID_SEARCH_MODELS.includes(args.model as SearchModelId)
          ? { model: args.model as SearchModelId }
          : {}),
        ...(args.extractionModel &&
        VALID_ANALYSIS_MODELS.includes(args.extractionModel as AnalysisModelId)
          ? { extractionModel: args.extractionModel as AnalysisModelId }
          : {}),
        ...(args.auditingModel &&
        VALID_ANALYSIS_MODELS.includes(args.auditingModel as AnalysisModelId)
          ? { auditingModel: args.auditingModel as AnalysisModelId }
          : {}),
        ...(args.stages && typeof args.stages === 'object' ? { stages: args.stages } : {}),
      },
      baseDefaults
    );

    const record = await executeGroundedSearch(config, {
      titleOverride: `[MCP Search] ${query.slice(0, 58)}`,
    });

    const persisted = await persistRunForRequest(req, record, {
      fallbackLabel: 'mcp:grounded_search',
    });

    const mode: ToolResponseMode = args.responseMode === 'full' ? 'full' : 'compact';
    return makeToolResult({
      responseMode: mode,
      persisted,
      runId: record.id,
      llmEnvelope: record.llmEnvelope,
      discoveries: record.discoveries,
      resolvedCitations: record.resolvedCitations || [],
      groundingIntegrity: record.groundingIntegrity,
      stageMetrics: record.stageMetrics,
      tokenEstimates: record.tokenEstimates,
      ...(mode === 'full' ? { run: record } : {}),
    });
  }

  if (toolName === 'verify_url') {
    const urlCheck = isSafePublicHttpUrl(String(args.url || ''));
    if (!urlCheck.ok) {
      return makeToolResult({ error: urlCheck.error }, true);
    }
    const claimText = typeof args.claimText === 'string' ? args.claimText.trim() : '';
    if (!claimText) {
      return makeToolResult({ error: 'A non-empty "claimText" string is required.' }, true);
    }

    const safeModel: AnalysisModelId | undefined = VALID_ANALYSIS_MODELS.includes(
      args.model as AnalysisModelId
    )
      ? (args.model as AnalysisModelId)
      : undefined;

    const verification = await verifyClaimWithUrlContext({
      url: urlCheck.url,
      claimText,
      contextQuery: typeof args.contextQuery === 'string' ? args.contextQuery.trim() : '',
      ...(safeModel ? { model: safeModel } : {}),
    });

    return makeToolResult({
      url: urlCheck.url,
      status: verification.status,
      verdict: verification.verdict,
      excerpt: verification.excerpt,
      checkedAt: verification.checkedAt,
    });
  }

  return makeToolResult({ error: `Unknown MCP tool: ${toolName}` }, true);
}

async function handleSingleRpcMessage(
  req: AuthRequest,
  msg: JsonRpcRequest
): Promise<JsonRpcResponse | null> {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return makeRpcError(null, -32600, 'Invalid Request');
  }

  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
  const id = hasId ? (msg.id as string | number | null) : null;
  const method = typeof msg.method === 'string' ? msg.method : '';

  if (msg.jsonrpc !== '2.0' || !method) {
    return hasId ? makeRpcError(id, -32600, 'Invalid JSON-RPC 2.0 request') : null;
  }

  // Notifications have no id and require no JSON-RPC response object
  if (!hasId || method.startsWith('notifications/')) {
    return null;
  }

  try {
    switch (method) {
      case 'initialize': {
        const requestedVersion =
          typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '';
        const negotiatedVersion = SUPPORTED_MCP_VERSIONS.includes(requestedVersion as any)
          ? requestedVersion
          : DEFAULT_MCP_VERSION;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: negotiatedVersion,
            capabilities: {
              tools: {
                listChanged: false,
              },
            },
            serverInfo: MCP_SERVER_INFO,
          },
        };
      }

      case 'ping': {
        return { jsonrpc: '2.0', id, result: {} };
      }

      case 'tools/list': {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            tools: MCP_TOOL_DEFINITIONS,
          },
        };
      }

      case 'tools/call': {
        const toolName = typeof msg.params?.name === 'string' ? msg.params.name.trim() : '';
        const toolArgs =
          msg.params?.arguments &&
          typeof msg.params.arguments === 'object' &&
          !Array.isArray(msg.params.arguments)
            ? msg.params.arguments
            : {};

        if (!toolName) {
          return makeRpcError(id, -32602, 'Invalid params: tool "name" is required.');
        }

        const exists = MCP_TOOL_DEFINITIONS.some((t) => t.name === toolName);
        if (!exists) {
          return makeRpcError(id, -32602, `Unknown tool: ${toolName}`);
        }

        const toolResult = await callMcpTool(req, toolName, toolArgs);
        return {
          jsonrpc: '2.0',
          id,
          result: toolResult,
        };
      }

      default:
        return makeRpcError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    const { message } = formatGeminiError(err);
    if (method === 'tools/call') {
      return {
        jsonrpc: '2.0',
        id,
        result: makeToolResult({ error: message }, true),
      };
    }
    return makeRpcError(id, -32603, message || 'Internal server error');
  }
}

export async function handleMcpPost(req: AuthRequest, res: Response) {
  const payload = req.body;
  if (!payload || (typeof payload !== 'object' && !Array.isArray(payload))) {
    return res
      .status(400)
      .json(makeRpcError(null, -32700, 'Parse error: expected JSON-RPC 2.0 object or array.'));
  }

  if (Array.isArray(payload)) {
    if (payload.length === 0) {
      return res.status(400).json(makeRpcError(null, -32600, 'Invalid Request: empty batch.'));
    }
    const responses = (
      await Promise.all(payload.map((item) => handleSingleRpcMessage(req, item)))
    ).filter((r): r is JsonRpcResponse => r !== null);

    if (responses.length === 0) {
      return res.status(202).end();
    }
    return res.status(200).json(responses);
  }

  const response = await handleSingleRpcMessage(req, payload as JsonRpcRequest);
  if (response === null) {
    return res.status(202).end();
  }
  return res.status(200).json(response);
}

export function handleMcpGet(_req: AuthRequest, res: Response) {
  res.setHeader('Allow', 'POST, DELETE');
  return res.status(405).json({
    jsonrpc: '2.0',
    error: {
      code: -32000,
      message: 'Method Not Allowed: this MCP server uses stateless POST Streamable HTTP.',
    },
    id: null,
  });
}

export function handleMcpDelete(_req: AuthRequest, res: Response) {
  return res.status(204).end();
}
