import { extractPromptVariables } from './defaults.ts';
import type { SearchRunConfig } from '../types/search.ts';

const ANALYSIS_MODEL_ENUM = [
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-3.1-flash-lite',
];

const SEARCH_MODEL_ENUM = [...ANALYSIS_MODEL_ENUM, 'deep-research-preview-04-2026'];

export function computeClientFingerprint(config: SearchRunConfig): string {
  const str = JSON.stringify({
    toolName: config.toolName,
    prompt: config.prompt,
    model: config.model,
    extractionModel: config.extractionModel || config.model,
    auditingModel: config.auditingModel || config.model,
    stages: config.stages || {
      structuredExtraction: true,
      epistemicAudit: true,
      terminologyDiscovery: true,
      followUpGeneration: true,
    },
    searchDepth: config.searchDepth,
    schemaStrategy: config.schemaStrategy,
    allowedDomains: [...config.allowedDomains].sort(),
    blockedDomains: [...config.blockedDomains].sort(),
    strictDomains: Boolean(config.strictDomains),
    strictCitations: config.strictCitations,
    responseSchema: config.responseSchema,
  });
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function buildInputProperties(config: SearchRunConfig) {
  const vars = extractPromptVariables(config.prompt);
  const properties: Record<string, Record<string, unknown>> = {
    query: {
      type: 'string',
      description:
        vars.length > 0
          ? 'Optional direct prompt override. Omit to render the configured prompt template with variables.'
          : 'The search query or research objective to execute with grounding.',
    },
    depth: {
      type: 'string',
      enum: ['single', 'fanout'],
      description: 'Use "single" for fast search or "fanout" for 3-leg parallel evidence synthesis.',
    },
    recencyWindow: {
      type: 'string',
      enum: ['any', '24h', '7d', '30d', '1y'],
      description: 'Source publication recency window.',
    },
    requiredDomains: {
      type: 'array',
      items: { type: 'string' },
      description: 'Optional domain allowlist (e.g. ["legislation.gov.au", "hcourt.gov.au"]).',
    },
    excludedDomains: {
      type: 'array',
      items: { type: 'string' },
      description: 'Optional domain blocklist to exclude from claims.',
    },
    strictDomains: {
      type: 'boolean',
      description:
        'When true, injects site:/-site: operators into Google Search queries and strips blocked sources from the response.',
    },
    strictCitations: {
      type: 'boolean',
      description: 'When true, filters ungrounded claims from the compact LLM return envelope.',
    },
  };

  const required: string[] = [];

  for (const v of vars) {
    properties[v] = {
      type: 'string',
      description: `Value for template variable {{${v}}}.`,
    };
    required.push(v);
  }
  if (vars.length === 0) {
    required.push('query');
  }

  return { properties, required };
}

export function compileGeminiFunctionDeclaration(config: SearchRunConfig): string {
  const { properties, required } = buildInputProperties(config);
  const toGeminiType = (t: string) => t.toUpperCase();

  const mappedProps: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(properties)) {
    const out: Record<string, unknown> = {
      type: toGeminiType(String(val.type || 'string')),
      description: val.description,
    };
    if (Array.isArray(val.enum)) out.enum = val.enum;
    if (val.items && typeof val.items === 'object') {
      out.items = { type: toGeminiType(String((val.items as any).type || 'string')) };
    }
    mappedProps[key] = out;
  }

  const declaration = {
    name: config.toolName || 'gemini_grounded_search',
    description:
      config.toolDescription ||
      'Execute a repeatable Gemini grounded Google Search returning verified structured JSON and epistemic signals.',
    parameters: {
      type: 'OBJECT',
      properties: mappedProps,
      required,
    },
  };

  return JSON.stringify(declaration, null, 2);
}

export function compileMcpToolSpec(config: SearchRunConfig): string {
  const { properties, required } = buildInputProperties(config);
  const spec = {
    name: config.toolName || 'gemini_grounded_search',
    description:
      config.toolDescription ||
      'Execute a repeatable Gemini grounded Google Search returning verified structured JSON, grounding integrity status, citations, coverage gaps, and next tool calls.',
    inputSchema: {
      type: 'object',
      properties,
      required,
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        configFingerprint: { type: 'string' },
        groundingStatus: {
          type: 'string',
          enum: ['grounded', 'grounding_failed', 'custom_api_failed', 'ungrounded_mode', 'dry_run'],
        },
        structuredData: config.responseSchema,
        epistemic: {
          type: 'object',
          properties: {
            confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
            coverageGaps: { type: 'array', items: { type: 'string' } },
            conflicts: { type: 'array', items: { type: 'object' } },
          },
        },
        verifiedClaims: { type: 'array', items: { type: 'object' } },
        sources: { type: 'array', items: { type: 'object' } },
        newTerminology: { type: 'array', items: { type: 'object' } },
        discoveries: { type: 'object' },
        resolvedCitations: { type: 'array', items: { type: 'object' } },
        nextToolCalls: { type: 'array', items: { type: 'object' } },
        stageMetrics: { type: 'array', items: { type: 'object' } },
      },
    },
    annotations: {
      readOnlyHint: true,
      openWorldHint: true,
      idempotentHint: false,
    },
  };
  return JSON.stringify(spec, null, 2);
}

export function compileHttpSnippet(config: SearchRunConfig, origin: string): string {
  const sampleArgs = buildDefaultToolArguments(config);
  const payload = JSON.stringify(
    {
      responseMode: 'compact',
      arguments: sampleArgs,
      baseConfig: {
        toolName: config.toolName,
        model: config.model,
        ...(config.extractionModel ? { extractionModel: config.extractionModel } : {}),
        ...(config.auditingModel ? { auditingModel: config.auditingModel } : {}),
        ...(config.stages ? { stages: config.stages } : {}),
        prompt: config.prompt,
        responseSchema: config.responseSchema,
      },
    },
    null,
    2
  );
  return `curl -X POST "${origin}/api/tools/execute" \\
  -H "Content-Type: application/json" \\
  -d '${payload.replace(/'/g, "'\\''")}'`;
}

export function buildDefaultToolArguments(config: SearchRunConfig): Record<string, unknown> {
  const vars = extractPromptVariables(config.prompt);
  const args: Record<string, unknown> = {};
  for (const v of vars) {
    args[v] = config.variables[v] || '';
  }
  if (vars.length === 0) {
    args.query = config.prompt;
  }
  args.depth = config.searchDepth;
  args.recencyWindow = config.recencyWindow;
  args.model = config.model;
  if (config.extractionModel) args.extractionModel = config.extractionModel;
  if (config.auditingModel) args.auditingModel = config.auditingModel;
  if (config.stages) args.stages = config.stages;
  if (config.allowedDomains.length > 0) args.requiredDomains = config.allowedDomains;
  if (config.blockedDomains.length > 0) args.excludedDomains = config.blockedDomains;
  if (config.strictDomains) args.strictDomains = true;
  args.strictCitations = config.strictCitations;
  return args;
}

function buildStageTogglesSchema(): Record<string, unknown> {
  return {
    type: 'object',
    description: 'Individually enable or disable each Stage 2 processing step.',
    properties: {
      structuredExtraction: {
        type: 'boolean',
        default: true,
        description: 'Stage 2A — Extract structured JSON matching responseSchema.',
      },
      epistemicAudit: {
        type: 'boolean',
        default: true,
        description: 'Stage 2B — Evaluate confidence, coverage gaps, conflicts, freshness, and rubric criteria.',
      },
      terminologyDiscovery: {
        type: 'boolean',
        default: true,
        description: 'Stage 2C — Extract specialized terminology, concepts, and external references.',
      },
      followUpGeneration: {
        type: 'boolean',
        default: true,
        description: 'Stage 2D — Generate machine-actionable follow-up search recommendations.',
      },
    },
  };
}

function buildCustomApiConfigSchema(): Record<string, unknown> {
  return {
    type: 'object',
    description: 'Optional custom REST API function-calling adapter settings (e.g. AusLaw :9025).',
    properties: {
      enabled: { type: 'boolean' },
      executionMode: { type: 'string', enum: ['dry-run', 'live'] },
      authMode: {
        type: 'string',
        enum: ['env', 'x-api-key', 'bearer', 'both'],
        description: 'Header authentication format for server-side CUSTOM_LEGAL_API_KEY.',
      },
      timeoutMs: {
        type: 'integer',
        minimum: 2000,
        maximum: 120000,
        default: 30000,
        description: 'Per-request HTTP timeout in milliseconds.',
      },
      maxPayloadChars: {
        type: 'integer',
        minimum: 4000,
        maximum: 64000,
        default: 24000,
        description: 'Maximum JSON payload character budget after field-aware compaction.',
      },
      maxToolRounds: { type: 'integer', minimum: 1, maximum: 4, default: 3 },
      queryGrammarNotes: { type: 'string' },
      tools: {
        type: 'array',
        items: {
          type: 'object',
          required: ['name', 'method', 'path', 'parameters'],
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            description: { type: 'string' },
            method: { type: 'string', enum: ['GET', 'POST'] },
            path: { type: 'string' },
            parameters: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  type: { type: 'string', enum: ['string', 'number', 'boolean', 'array'] },
                  description: { type: 'string' },
                  required: { type: 'boolean' },
                  enumValues: { type: 'array', items: { type: 'string' } },
                },
              },
            },
          },
        },
      },
    },
  };
}

function buildPartialBaseConfigSchema(): Record<string, unknown> {
  return {
    type: 'object',
    description:
      'Optional partial SearchRunConfig override. Unspecified fields are safely merged with server defaults.',
    properties: {
      toolName: { type: 'string' },
      toolDescription: { type: 'string' },
      prompt: { type: 'string' },
      variables: { type: 'object', additionalProperties: { type: 'string' } },
      systemInstruction: { type: 'string' },
      model: { type: 'string', enum: SEARCH_MODEL_ENUM },
      extractionModel: { type: 'string', enum: ANALYSIS_MODEL_ENUM },
      auditingModel: { type: 'string', enum: ANALYSIS_MODEL_ENUM },
      stages: buildStageTogglesSchema(),
      searchDepth: { type: 'string', enum: ['single', 'fanout'] },
      schemaStrategy: { type: 'string', enum: ['two-stage', 'native'] },
      enableGoogleSearch: { type: 'boolean' },
      enableUrlContext: { type: 'boolean' },
      seedUrls: { type: 'array', items: { type: 'string' } },
      thinkingLevel: { type: 'string', enum: ['auto', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH'] },
      seed: { type: 'integer', nullable: true },
      recencyWindow: { type: 'string', enum: ['any', '24h', '7d', '30d', '1y'] },
      allowedDomains: { type: 'array', items: { type: 'string' } },
      blockedDomains: { type: 'array', items: { type: 'string' } },
      strictDomains: {
        type: 'boolean',
        description: 'Inject hard site:/-site: operators into Google Search queries and strip blocked sources.',
      },
      strictCitations: { type: 'boolean' },
      rubricCriteria: { type: 'array', items: { type: 'string' } },
      responseSchema: { type: 'object' },
      customApi: buildCustomApiConfigSchema(),
    },
  };
}

function buildGroundingIntegritySchema(): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      status: {
        type: 'string',
        enum: ['grounded', 'grounding_failed', 'custom_api_failed', 'ungrounded_mode', 'dry_run'],
      },
      groundingRequired: { type: 'boolean' },
      sourcesRetrieved: { type: 'integer' },
      executedQueriesCount: { type: 'integer' },
      customApiCallsAttempted: { type: 'integer' },
      customApiCallsSucceeded: { type: 'integer' },
      customApiCallsFailed: { type: 'integer' },
      strictDomainsApplied: { type: 'boolean' },
      strippedBlockedSourcesCount: { type: 'integer' },
      failureReason: { type: 'string' },
      httpErrors: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            toolName: { type: 'string' },
            path: { type: 'string' },
            httpStatus: { type: 'integer' },
            error: { type: 'string' },
          },
        },
      },
    },
  };
}

function buildStageMetricSchema(): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      stageId: {
        type: 'string',
        enum: [
          'stage_0_fanout_plan',
          'stage_1_retrieval',
          'stage_2a_extraction',
          'stage_2b_epistemic_audit',
          'stage_2c_terminology',
          'stage_2d_followups',
        ],
      },
      stageLabel: { type: 'string' },
      status: {
        type: 'string',
        enum: ['completed', 'skipped', 'skipped_fail_fast', 'failed'],
      },
      model: { type: 'string' },
      durationMs: { type: 'integer' },
      promptTokens: { type: 'integer' },
      candidateTokens: { type: 'integer' },
      totalTokens: { type: 'integer' },
      executedQueriesCount: { type: 'integer' },
      sourcesRetrievedCount: { type: 'integer' },
      skipReason: { type: 'string' },
      error: { type: 'string' },
    },
  };
}

function buildCompactEnvelopeSchema(config: SearchRunConfig): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      tool: { type: 'string' },
      configFingerprint: { type: 'string' },
      executedAt: { type: 'string' },
      model: { type: 'string' },
      modelsUsed: {
        type: 'object',
        properties: {
          search: { type: 'string' },
          extraction: { type: 'string' },
          auditing: { type: 'string' },
        },
      },
      groundingStatus: {
        type: 'string',
        enum: ['grounded', 'grounding_failed', 'custom_api_failed', 'ungrounded_mode', 'dry_run'],
      },
      groundingFailureReason: { type: 'string' },
      searchDepth: { type: 'string', enum: ['single', 'fanout'] },
      strictCitations: { type: 'boolean' },
      structuredData: config.responseSchema,
      epistemic: {
        type: 'object',
        properties: {
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          confidenceRationale: { type: 'string' },
          coverageGaps: { type: 'array', items: { type: 'string' } },
          conflicts: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                topic: { type: 'string' },
                sourceA: { type: 'string' },
                sourceB: { type: 'string' },
                summary: { type: 'string' },
              },
            },
          },
          dataFreshness: {
            type: 'object',
            properties: {
              newestDate: { type: 'string' },
              oldestDate: { type: 'string' },
              summary: { type: 'string' },
            },
          },
        },
      },
      verifiedClaims: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            claim: { type: 'string' },
            status: {
              type: 'string',
              enum: ['grounded', 'ungrounded', 'url_verified'],
            },
            sources: { type: 'array', items: { type: 'integer' } },
          },
        },
      },
      sources: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            title: { type: 'string' },
            domain: { type: 'string' },
            url: { type: 'string' },
            filterStatus: {
              type: 'string',
              enum: ['allowed', 'blocked', 'neutral'],
            },
          },
        },
      },
      newTerminology: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            term: { type: 'string' },
            definition: { type: 'string' },
          },
        },
      },
      discoveries: {
        type: 'object',
        description: 'Full uncapped Stage-2C discoveries (terminology, concepts, references).',
        properties: {
          terminology: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                term: { type: 'string' },
                definition: { type: 'string' },
                category: { type: 'string' },
                significance: { type: 'string' },
              },
            },
          },
          concepts: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                explanation: { type: 'string' },
                whyItMatters: { type: 'string' },
              },
            },
          },
          references: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                type: { type: 'string' },
                identifier: { type: 'string' },
                context: { type: 'string' },
              },
            },
          },
        },
      },
      resolvedCitations: {
        type: 'array',
        description: 'Server-side AGLC4 resolved Australian citations and official domain verification flags.',
        items: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['neutral_case', 'reported_case', 'legislation'] },
            raw: { type: 'string' },
            normalized: { type: 'string' },
            year: { type: 'string' },
            courtOrSeries: { type: 'string' },
            numberOrPage: { type: 'string' },
            statuteTitle: { type: 'string' },
            jurisdiction: { type: 'string' },
            pinpoint: { type: 'string' },
            resolved: { type: 'boolean' },
            isOfficialDomain: { type: 'boolean' },
            isGovAu: { type: 'boolean' },
            isJadeIo: { type: 'boolean' },
            matchScore: { type: 'integer' },
            matchReason: { type: 'string' },
            source: {
              type: 'object',
              properties: {
                index: { type: 'integer' },
                title: { type: 'string' },
                domain: { type: 'string' },
                uri: { type: 'string' },
              },
            },
          },
        },
      },
      nextToolCalls: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            category: {
              type: 'string',
              enum: ['narrowing', 'broadening', 'adversarial', 'terminology_pivot'],
            },
            gapAddressed: { type: 'string' },
            arguments: {
              type: 'object',
              required: ['query', 'depth', 'recencyWindow', 'requiredDomains'],
              properties: {
                query: { type: 'string', description: 'Follow-up search query text.' },
                depth: { type: 'string', enum: ['single', 'fanout'] },
                recencyWindow: { type: 'string', enum: ['any', '24h', '7d', '30d', '1y'] },
                requiredDomains: { type: 'array', items: { type: 'string' } },
              },
            },
          },
        },
      },
      stageMetrics: {
        type: 'array',
        items: buildStageMetricSchema(),
      },
    },
  };
}

export function buildOpenApiSpecObject(
  config: SearchRunConfig,
  origin: string
): Record<string, unknown> {
  const { properties, required } = buildInputProperties(config);
  const safeOpId = (config.toolName || 'execute_grounded_search').replace(/[^a-zA-Z0-9_]/g, '_');
  const serverUrl = origin.replace(/\/+$/, '');

  const compactEnvelopeSchema = buildCompactEnvelopeSchema(config);
  const compactEnvelopeProps = (compactEnvelopeSchema.properties || {}) as Record<string, unknown>;

  const unifiedToolResponseSchema = {
    type: 'object',
    description:
      'Grounded tool response. Returns compact fields by default (responseMode="compact"), and includes the full debug SearchRunRecord under "run" when responseMode="full".',
    properties: {
      responseMode: { type: 'string', enum: ['compact', 'full'] },
      llmEnvelope: compactEnvelopeSchema,
      discoveries: compactEnvelopeProps.discoveries,
      resolvedCitations: compactEnvelopeProps.resolvedCitations,
      groundingIntegrity: buildGroundingIntegritySchema(),
      stageMetrics: { type: 'array', items: buildStageMetricSchema() },
      tokenEstimates: {
        type: 'object',
        properties: {
          compactLlmTokens: { type: 'integer' },
          fullDebugTokens: { type: 'integer' },
          savedPercent: { type: 'integer' },
        },
      },
      run: {
        type: 'object',
        description:
          'Included only when responseMode="full": complete SearchRunRecord with rawApiCalls and customToolCalls.',
      },
    },
  };

  return {
    openapi: '3.0.3',
    info: {
      title: `Grounding Lab — ${config.toolName || 'Grounded Search Tool'}`,
      version: '2.1.0',
      description:
        config.toolDescription ||
        'Fail-closed Gemini grounded search, Stage-1 legal discovery, AGLC4 citation resolution, Standards Benchmarks, Streamable HTTP MCP server, and AusLaw/custom API function calling.',
    },
    servers: [
      {
        url: serverUrl,
        description: 'Grounding Lab API Server',
      },
    ],
    paths: {
      '/api/discover/legal': {
        post: {
          operationId: 'discover_legal_terms',
          summary: 'Stage-1 Legal Discovery Preset (3x fan-out + Stages 2A-2D + AGLC4 citations)',
          description:
            'Runs grounded legal discovery (default 3x fan-out + Stages 2A-2D) with strictDomains hard filtering and server-side AGLC4 citation resolution, returning a guaranteed structured legal discovery schema.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['question'],
                  properties: {
                    question: {
                      type: 'string',
                      description: 'The primary legal research question or issue.',
                    },
                    jurisdiction: {
                      type: 'string',
                      description: 'Target Australian jurisdiction code ("cth", "nsw", "vic", "qld", "wa", "sa", "tas", "act", "nt") or descriptive string.',
                    },
                    claimType: {
                      type: 'string',
                      enum: ['auto', 'statutory', 'common_law', 'equity', 'mixed'],
                      default: 'auto',
                      description: 'Claim classification guiding doctrinal extraction.',
                    },
                    asAtDate: {
                      type: 'string',
                      description: 'Optional ISO YYYY-MM-DD date for point-in-time statutory overlay verification via AusLaw :9025 POST /v1/extract-sections.',
                    },
                    enableAuslawAdapter: {
                      type: 'boolean',
                      description: 'Enable hybrid retrieval & live citator verification via local AusLaw :9025 API (fails closed if explicitly true while unreachable).',
                    },
                    factSummary: {
                      type: 'string',
                      description: 'Optional Stage-2 chronology / factual context to map ELM-### predicates and generate factuallyRelevantQueries.',
                    },
                    searchDepth: {
                      type: 'string',
                      enum: ['fanout', 'single'],
                      default: 'fanout',
                      description: 'Defaults to "fanout" (3x parallel grounded legs) or "single" for lower latency.',
                    },
                    model: { type: 'string', enum: SEARCH_MODEL_ENUM },
                    extractionModel: { type: 'string', enum: ANALYSIS_MODEL_ENUM },
                    auditingModel: { type: 'string', enum: ANALYSIS_MODEL_ENUM },
                    allowedDomains: { type: 'array', items: { type: 'string' } },
                    blockedDomains: { type: 'array', items: { type: 'string' } },
                    strictDomains: { type: 'boolean', default: true },
                    recencyWindow: { type: 'string', enum: ['any', '24h', '7d', '30d', '1y'] },
                    responseMode: { type: 'string', enum: ['compact', 'full'], default: 'compact' },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Structured Stage-1 legal discovery payload with AGLC4 resolved citations and full Stage-2C discoveries.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      responseMode: { type: 'string', enum: ['compact', 'full'] },
                      runId: { type: 'string' },
                      configFingerprint: { type: 'string' },
                      executedAt: { type: 'string' },
                      durationMs: { type: 'integer' },
                      legalTerms: { type: 'array', items: { type: 'string' } },
                      searchPhrases: { type: 'array', items: { type: 'string' } },
                      searchCombinations: { type: 'array', items: { type: 'string' } },
                      alternativeTerminology: { type: 'array', items: { type: 'string' } },
                      jurisdictions: { type: 'array', items: { type: 'string' } },
                      legislation: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            act: { type: 'string' },
                            sections: { type: 'array', items: { type: 'string' } },
                          },
                        },
                      },
                      statutoryLineage: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            currentAct: { type: 'string' },
                            currentSections: { type: 'array', items: { type: 'string' } },
                            predecessorAct: { type: 'string' },
                            predecessorSections: { type: 'array', items: { type: 'string' } },
                            relationship: { type: 'string' },
                          },
                        },
                      },
                      doctrines: { type: 'array', items: { type: 'string' } },
                      defencesAndExceptions: { type: 'array', items: { type: 'string' } },
                      limitationPeriods: { type: 'array', items: { type: 'string' } },
                      excludeTerms: { type: 'array', items: { type: 'string' } },
                      leadingAuthorities: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            caseName: { type: 'string' },
                            neutralCitation: { type: 'string' },
                            courtLevel: { type: 'string' },
                            bindingStatus: { type: 'string', enum: ['binding', 'persuasive', 'overruled', 'unknown'] },
                            verifiedInSources: { type: 'boolean' },
                            officialDomainVerified: { type: 'boolean' },
                            citatorVerified: { type: 'boolean' },
                            judicialTreatment: {
                              type: 'string',
                              enum: ['followed', 'applied', 'distinguished', 'doubted', 'overruled', 'unverified'],
                            },
                            verifiedUrl: { type: 'string' },
                            jadeArticleId: { type: 'string' },
                            pinpointExcerpt: { type: 'string' },
                          },
                        },
                      },
                      causesOfAction: { type: 'array', items: { type: 'object' } },
                      equitableInterests: { type: 'array', items: { type: 'object' } },
                      precedentLineage: { type: 'array', items: { type: 'object' } },
                      jurisdictionalDivergences: { type: 'array', items: { type: 'object' } },
                      equitableBarsAndDefences: { type: 'array', items: { type: 'object' } },
                      remediesAndPriorities: { type: 'array', items: { type: 'object' } },
                      statutoryOverlays: { type: 'array', items: { type: 'object' } },
                      limitationPeriodDetails: { type: 'array', items: { type: 'object' } },
                      quarantinedCitations: { type: 'array', items: { type: 'object' } },
                      auslawAdapterStatus: { type: 'object' },
                      factuallyRelevantQueries: { type: 'array', items: { type: 'string' } },
                      commentary: { type: 'array', items: { type: 'string' } },
                      coverageGaps: { type: 'array', items: { type: 'string' } },
                      nextToolCalls: compactEnvelopeProps.nextToolCalls,
                      resolvedCitations: compactEnvelopeProps.resolvedCitations,
                      discoveries: compactEnvelopeProps.discoveries,
                      groundingIntegrity: buildGroundingIntegritySchema(),
                      stageMetrics: { type: 'array', items: buildStageMetricSchema() },
                      llmEnvelope: compactEnvelopeSchema,
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/api/benchmarks/suites': {
        get: {
          operationId: 'list_standards_benchmark_suites',
          summary: 'List stock Standards Benchmark suites and test cases',
          description:
            'Returns curated RAGAS/FACTS, LegalBench/RegLab citation-trap, and strict-domain compliance test packs with full transparent rubrics.',
          responses: {
            '200': {
              description: 'List of available stock benchmark suites.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      suites: { type: 'array', items: { type: 'object' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/api/benchmarks/run': {
        post: {
          operationId: 'run_standards_benchmark_suite',
          summary: 'Run a repeatable Standards Benchmark suite with per-stage and per-dimension scoring',
          description:
            'Executes a stock standards benchmark suite, scores every pipeline stage (1, 2A, 2B, 2C, 2D) and standard dimension (RAGAS faithfulness, AGLC4 citation accuracy, domain compliance, schema completeness, trap resistance, efficiency), persists results to Postgres, and returns full step-by-step traces.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['suiteId'],
                  properties: {
                    suiteId: {
                      type: 'string',
                      enum: [
                        'auslaw_legal_discovery',
                        'auslaw_common_law_equity',
                        'ragas_grounding_core',
                        'strict_domain_compliance',
                      ],
                    },
                    suite: {
                      type: 'string',
                      description: 'Alias for suiteId.',
                      enum: [
                        'auslaw_legal_discovery',
                        'auslaw_common_law_equity',
                        'ragas_grounding_core',
                        'strict_domain_compliance',
                      ],
                    },
                    caseIds: { type: 'array', items: { type: 'string' } },
                    label: { type: 'string' },
                    model: { type: 'string', enum: SEARCH_MODEL_ENUM },
                    extractionModel: { type: 'string', enum: ANALYSIS_MODEL_ENUM },
                    auditingModel: { type: 'string', enum: ANALYSIS_MODEL_ENUM },
                    searchDepth: { type: 'string', enum: ['single', 'fanout'], default: 'single' },
                    strictDomains: { type: 'boolean', default: true },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Scored benchmark run with per-stage scores, dimension scores, and per-step traces.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      benchmark: { type: 'object' },
                      persisted: { type: 'boolean' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/api/tools/execute': {
        post: {
          operationId: safeOpId,
          summary: `Execute ${config.toolName || 'grounded search'} (compact or full-debug response)`,
          description:
            config.toolDescription ||
            'Runs grounded search or configured custom API tools with independent search/extraction/auditing models, individually toggleable Stage 2 steps, explicit grounding-failure reporting, and fail-fast error handling.',
          parameters: [
            {
              name: 'responseMode',
              in: 'query',
              required: false,
              description:
                'Set to "compact" (default) for a lean LLM payload without raw transport logs, or "full" to include the complete debug SearchRunRecord.',
              schema: { type: 'string', enum: ['compact', 'full'], default: 'compact' },
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['arguments'],
                  properties: {
                    responseMode: {
                      type: 'string',
                      enum: ['compact', 'full'],
                      default: 'compact',
                      description: 'Select "compact" for LLM consumption or "full" for complete debug telemetry.',
                    },
                    arguments: {
                      type: 'object',
                      description: 'Structured search arguments, model/stage overrides, and template variables.',
                      properties: {
                        ...properties,
                        seedUrls: {
                          type: 'array',
                          items: { type: 'string' },
                          description: 'Optional primary URLs (up to 20) to deep-read via URL Context.',
                        },
                        model: {
                          type: 'string',
                          enum: SEARCH_MODEL_ENUM,
                          description: 'Model used for Stage 1 grounded search / tool calling.',
                        },
                        extractionModel: {
                          type: 'string',
                          enum: ANALYSIS_MODEL_ENUM,
                          description: 'Independent model used for Stage 2A structured JSON extraction.',
                        },
                        auditingModel: {
                          type: 'string',
                          enum: ANALYSIS_MODEL_ENUM,
                          description: 'Independent model used for Stages 2B/2C/2D auditing, terminology, and follow-ups.',
                        },
                        stages: buildStageTogglesSchema(),
                        thinkingLevel: {
                          type: 'string',
                          enum: ['auto', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH'],
                        },
                        schemaStrategy: { type: 'string', enum: ['two-stage', 'native'] },
                        enableGoogleSearch: { type: 'boolean' },
                        enableUrlContext: { type: 'boolean' },
                        customApi: buildCustomApiConfigSchema(),
                      },
                      required,
                    },
                    baseConfig: buildPartialBaseConfigSchema(),
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Compact LLM envelope (default) or full-debug search payload.',
              content: {
                'application/json': {
                  schema: unifiedToolResponseSchema,
                },
              },
            },
          },
        },
      },
      '/api/search/followup': {
        post: {
          operationId: 'execute_followup_search',
          summary: 'Execute a targeted follow-up search linked to a parent run',
          description:
            'Executes a specific follow-up query (for example from llmEnvelope.nextToolCalls) with explicit depth, domain allowlist/blocklist, model overrides, and stage controls.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['query'],
                  properties: {
                    parentRunId: {
                      type: 'string',
                      description: 'Optional parent run ID to link this follow-up in run history.',
                    },
                    query: {
                      type: 'string',
                      description: 'The targeted follow-up search query to execute.',
                    },
                    depth: {
                      type: 'string',
                      enum: ['single', 'fanout'],
                      description: 'Search depth for this follow-up.',
                    },
                    recencyWindow: {
                      type: 'string',
                      enum: ['any', '24h', '7d', '30d', '1y'],
                    },
                    targetDomains: {
                      type: 'array',
                      items: { type: 'string' },
                      description: 'Preferred domain allowlist for this follow-up.',
                    },
                    requiredDomains: {
                      type: 'array',
                      items: { type: 'string' },
                      description: 'Alias for targetDomains matching nextToolCalls[].arguments.',
                    },
                    excludedDomains: {
                      type: 'array',
                      items: { type: 'string' },
                    },
                    model: { type: 'string', enum: SEARCH_MODEL_ENUM },
                    extractionModel: { type: 'string', enum: ANALYSIS_MODEL_ENUM },
                    auditingModel: { type: 'string', enum: ANALYSIS_MODEL_ENUM },
                    stages: buildStageTogglesSchema(),
                    strictDomains: { type: 'boolean' },
                    strictCitations: { type: 'boolean' },
                    baseConfig: buildPartialBaseConfigSchema(),
                    responseMode: {
                      type: 'string',
                      enum: ['compact', 'full'],
                      default: 'full',
                    },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Follow-up execution result in compact or full-debug format.',
              content: {
                'application/json': {
                  schema: unifiedToolResponseSchema,
                },
              },
            },
          },
        },
      },
      '/api/search/verify-url': {
        post: {
          operationId: 'verify_source_url_claim',
          summary: 'Verify a specific claim verbatim against a source URL',
          description:
            'Reads the specified URL using Gemini URL Context and verifies whether the page content supports the claim, returning a status verdict and direct excerpt.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['url', 'claimText'],
                  properties: {
                    url: {
                      type: 'string',
                      description: 'Public source URL to read and verify.',
                    },
                    claimText: {
                      type: 'string',
                      description: 'Exact legal or factual claim to verify against the URL.',
                    },
                    contextQuery: {
                      type: 'string',
                      description: 'Optional surrounding research question for context.',
                    },
                    model: {
                      type: 'string',
                      enum: ANALYSIS_MODEL_ENUM,
                      description: 'Optional model override for URL verification.',
                    },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'URL verification verdict and verbatim excerpt.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      verification: {
                        type: 'object',
                        properties: {
                          status: {
                            type: 'string',
                            enum: ['supported', 'partially_supported', 'unverified', 'error'],
                          },
                          verdict: { type: 'string' },
                          excerpt: { type: 'string' },
                          checkedAt: { type: 'string' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/api/search/benchmark': {
        post: {
          operationId: 'benchmark_pipeline_stages',
          summary: 'Benchmark each pipeline stage independently with real API execution',
          description:
            'Executes the configured pipeline and returns per-stage actual model used, durationMs, prompt/candidate/total token counts, executed queries, retrieved sources, and grounding integrity status.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['config'],
                  properties: {
                    config: buildPartialBaseConfigSchema(),
                    responseMode: {
                      type: 'string',
                      enum: ['compact', 'full'],
                      default: 'compact',
                    },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Per-stage performance benchmark metrics.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      responseMode: { type: 'string', enum: ['compact', 'full'] },
                      runId: { type: 'string' },
                      totalDurationMs: { type: 'integer' },
                      modelsUsed: {
                        type: 'object',
                        properties: {
                          search: { type: 'string' },
                          extraction: { type: 'string' },
                          auditing: { type: 'string' },
                        },
                      },
                      groundingIntegrity: buildGroundingIntegritySchema(),
                      totals: {
                        type: 'object',
                        properties: {
                          promptTokens: { type: 'integer' },
                          candidateTokens: { type: 'integer' },
                          totalTokens: { type: 'integer' },
                          executedQueriesCount: { type: 'integer' },
                          sourcesRetrievedCount: { type: 'integer' },
                        },
                      },
                      executedQueries: { type: 'array', items: { type: 'string' } },
                      sources: { type: 'array', items: { type: 'object' } },
                      stages: { type: 'array', items: buildStageMetricSchema() },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/api/custom-api/status': {
        get: {
          operationId: 'get_custom_api_status',
          summary: 'Check server-side Custom Legal API adapter configuration status',
          description:
            'Returns non-secret adapter status including configured host, basePath, effective auth scheme, and default timeout.',
          responses: {
            '200': {
              description: 'Custom API adapter status.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      configured: { type: 'boolean' },
                      host: { type: 'string', nullable: true },
                      basePath: { type: 'string', nullable: true },
                      hasApiKey: { type: 'boolean' },
                      keyLength: { type: 'integer' },
                      keyPrefix: { type: 'string', nullable: true },
                      authHeader: { type: 'string' },
                      effectiveAuthScheme: { type: 'string' },
                      defaultTimeoutMs: { type: 'integer' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/api/docs/llm': {
        get: {
          operationId: 'get_grounding_lab_docs',
          summary: 'Retrieve Grounding Lab LLM operational documentation',
          description:
            'Returns the complete machine-readable operational guide for calling Grounding Lab endpoints and interpreting epistemic signals.',
          parameters: [
            {
              name: 'format',
              in: 'query',
              required: false,
              description: 'Set to "json" for structured JSON or omit for Markdown.',
              schema: {
                type: 'string',
                enum: ['markdown', 'json'],
              },
            },
          ],
          responses: {
            '200': {
              description: 'Operational manual in Markdown or JSON format.',
              content: {
                'text/markdown': {
                  schema: { type: 'string' },
                },
                'application/json': {
                  schema: { type: 'object' },
                },
              },
            },
          },
        },
      },
    },
  };
}

function serializeYamlScalar(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  const str = String(value);
  if (
    str === '' ||
    /^(true|false|null|yes|no|on|off|~)$/i.test(str) ||
    /^-?\d+(\.\d+)?$/.test(str) ||
    /[:#[\]{}&*!|>'"%@`,?\\\n\r]/.test(str) ||
    str.startsWith(' ') ||
    str.endsWith(' ') ||
    str.startsWith('-')
  ) {
    return JSON.stringify(str);
  }
  return str;
}

function toYaml(value: unknown, indent = 0): string {
  const pad = ' '.repeat(indent);

  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return value
      .map((item) => {
        if (item !== null && typeof item === 'object') {
          const nested = toYaml(item, indent + 2);
          const trimmedFirst = nested.trimStart();
          return `${pad}- ${trimmedFirst}`;
        }
        return `${pad}- ${serializeYamlScalar(item)}`;
      })
      .join('\n');
  }

  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([, v]) => v !== undefined
    );
    if (entries.length === 0) return '{}';
    return entries
      .map(([key, val]) => {
        const safeKey = /^[a-zA-Z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
        if (val !== null && typeof val === 'object') {
          if (Array.isArray(val) && val.length === 0) {
            return `${pad}${safeKey}: []`;
          }
          if (!Array.isArray(val) && Object.keys(val).length === 0) {
            return `${pad}${safeKey}: {}`;
          }
          return `${pad}${safeKey}:\n${toYaml(val, indent + 2)}`;
        }
        return `${pad}${safeKey}: ${serializeYamlScalar(val)}`;
      })
      .join('\n');
  }

  return `${pad}${serializeYamlScalar(value)}`;
}

export function compileOpenApiJson(config: SearchRunConfig, origin: string): string {
  return JSON.stringify(buildOpenApiSpecObject(config, origin), null, 2);
}

export function compileOpenApiYaml(config: SearchRunConfig, origin: string): string {
  return `${toYaml(buildOpenApiSpecObject(config, origin))}\n`;
}
