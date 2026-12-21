import type {
  AnalysisModelId,
  CustomApiAdapterConfig,
  CustomApiAuthMode,
  PipelineStageToggles,
  SchemaFieldDef,
  SearchModelId,
  SearchPlaybook,
  SearchRunConfig,
} from '../types/search.ts';

export const DEFAULT_PIPELINE_STAGES: PipelineStageToggles = {
  structuredExtraction: true,
  epistemicAudit: true,
  terminologyDiscovery: true,
  followUpGeneration: true,
};

export const VALID_ANALYSIS_MODELS: AnalysisModelId[] = [
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-3.1-flash-lite',
];

export const VALID_SEARCH_MODELS: SearchModelId[] = [
  ...VALID_ANALYSIS_MODELS,
  'deep-research-preview-04-2026',
];

export const AUSLAW_9025_QUERY_GRAMMAR_NOTES = [
  'AusLaw (:9025) Australian Legal Corpus API — Strictly call the 8 declared endpoints (relative to /gemini-probe/v1) using their exact HTTP methods and field names.',
  '1. WAVE 1 (DIRECT PRIMARY RETRIEVAL): Do NOT probe corpus metadata. Call getLegislationSection (using full canonical Act title in "act", section number in "section", and point-in-time "as_at" YYYY-MM-DD) alongside searchCaseLaw and/or getLeadingCasesByStatute directly.',
  '2. STATUTORY & DOCTRINAL QUERY GRAMMAR: Decompose the legal issue into jurisdiction (cth, nsw, vic, qld, wa, sa, tas, act, nt), governing Act, and discrete elements. Translate plain-English facts into statutory wording and Australian court catchwords.',
  '3. WAVE 2+ (PINPOINT VERIFICATION & CITATOR): Follow up on Wave 1 hits with fetchDocumentExcerpt (exact URL + integer paragraph + window) or getFullCaseJudgment (integer article_id extracted from https://jade.io/article/<article_id>), and always check subsequent judicial treatment with getCitingCases and citation validity with validateLegalCitation.',
  '4. ZERO FABRICATION: Never invent citations, neutral citation numbers, or paragraph numbers not returned by tool responses.',
].join('\n');

const LEGACY_AUSLAW_TOOL_NAMES = new Set([
  'auslaw_search_cases',
  'auslaw_get_case',
  'auslaw_search_legislation',
  'auslaw_get_section',
  'auslaw_check_citator',
  'auslaw_resolve_citations',
  'auslaw_search_passages',
  'auslaw_corpus_metadata',
]);

const LEGACY_AUSLAW_PATHS = new Set([
  '/corpus/metadata',
  '/passages/search',
  '/cases/get',
  '/citator/check',
  '/citations/resolve',
]);

export function createAusLaw9025Tools(): CustomApiAdapterConfig['tools'] {
  return [
    {
      id: 'tool_searchLegislation',
      name: 'searchLegislation',
      description:
        'Search Australian Commonwealth, State, and Territory legislation via POST /legislation/search.',
      method: 'POST',
      path: '/legislation/search',
      parameters: [
        {
          name: 'query',
          type: 'string',
          description: 'Keywords or Act title search query (e.g. "Fair Work Act 2009 general protections").',
          required: true,
        },
        {
          name: 'jurisdiction',
          type: 'string',
          description: 'Australian jurisdiction code (lowercase).',
          required: false,
          enumValues: ['cth', 'nsw', 'vic', 'qld', 'wa', 'sa', 'tas', 'act', 'nt'],
        },
        {
          name: 'limit',
          type: 'number',
          description: 'Maximum results to return (integer 1-50, default 10).',
          required: false,
        },
      ],
    },
    {
      id: 'tool_getLegislationSection',
      name: 'getLegislationSection',
      description:
        'Retrieve verbatim Australian statutory section text via POST /legislation/section using exact field names "act", "section", and optional "as_at" (YYYY-MM-DD).',
      method: 'POST',
      path: '/legislation/section',
      parameters: [
        {
          name: 'act',
          type: 'string',
          description:
            'Full canonical short title of the Act (MUST use field name "act", e.g. "Fair Work Act 2009").',
          required: true,
        },
        {
          name: 'section',
          type: 'string',
          description: 'Section or subsection number (e.g. "340" or "361").',
          required: true,
        },
        {
          name: 'jurisdiction',
          type: 'string',
          description: 'Optional Australian jurisdiction code (e.g. "cth", "nsw", "vic", "qld").',
          required: false,
          enumValues: ['cth', 'nsw', 'vic', 'qld', 'wa', 'sa', 'tas', 'act', 'nt'],
        },
        {
          name: 'as_at',
          type: 'string',
          description: 'Optional point-in-time date in YYYY-MM-DD format (MUST use field name "as_at").',
          required: false,
        },
        {
          name: 'include_html',
          type: 'boolean',
          description: 'Whether to include raw HTML markup (default false).',
          required: false,
        },
        {
          name: 'max_chars',
          type: 'number',
          description: 'Maximum character length for section text (default 20000).',
          required: false,
        },
      ],
    },
    {
      id: 'tool_searchCaseLaw',
      name: 'searchCaseLaw',
      description:
        'Search Australian judicial decisions and tribunal judgments via POST /cases/search with optional Jade and AustLII federation.',
      method: 'POST',
      path: '/cases/search',
      parameters: [
        {
          name: 'query',
          type: 'string',
          description:
            'Boolean/keyword legal search query (e.g. "adverse action" AND "workplace right" AND "s 340").',
          required: true,
        },
        {
          name: 'jurisdiction',
          type: 'string',
          description: 'Optional Australian jurisdiction code (e.g. "cth", "nsw", "vic", "qld").',
          required: false,
        },
        {
          name: 'limit',
          type: 'number',
          description: 'Maximum results to return (integer 1-50, default 10).',
          required: false,
        },
        {
          name: 'sortBy',
          type: 'string',
          description: 'Sort order for case results.',
          required: false,
          enumValues: ['relevance', 'date'],
        },
        {
          name: 'includeJade',
          type: 'boolean',
          description: 'Include Jade indexed Australian case law (default true).',
          required: false,
        },
        {
          name: 'federate_austlii',
          type: 'boolean',
          description: 'Federate search across AustLII records (default true).',
          required: false,
        },
      ],
    },
    {
      id: 'tool_getFullCaseJudgment',
      name: 'getFullCaseJudgment',
      description:
        'Fetch full judgment text from Jade via GET /cases/jade/{article_id} using the integer article_id extracted from https://jade.io/article/<article_id>.',
      method: 'GET',
      path: '/cases/jade/{article_id}',
      parameters: [
        {
          name: 'article_id',
          type: 'number',
          description: 'Integer Jade article ID extracted from https://jade.io/article/<article_id>.',
          required: true,
        },
      ],
    },
    {
      id: 'tool_getLeadingCasesByStatute',
      name: 'getLeadingCasesByStatute',
      description:
        'Retrieve leading Australian judicial authorities interpreting a specific Act and section via POST /citator/leading-cases.',
      method: 'POST',
      path: '/citator/leading-cases',
      parameters: [
        {
          name: 'legislation',
          type: 'string',
          description: 'Full canonical title of the Act (e.g. "Fair Work Act 2009").',
          required: true,
        },
        {
          name: 'section',
          type: 'string',
          description: 'Optional statutory section number (e.g. "340").',
          required: false,
        },
        {
          name: 'jurisdiction',
          type: 'string',
          description: 'Optional Australian jurisdiction code (e.g. "cth", "nsw", "vic").',
          required: false,
        },
        {
          name: 'court',
          type: 'string',
          description: 'Optional court filter (e.g. "HCA", "FCAFC", "FCA", "NSWCA").',
          required: false,
        },
        {
          name: 'limit',
          type: 'number',
          description: 'Maximum number of leading cases to return (integer, default 25).',
          required: false,
        },
      ],
    },
    {
      id: 'tool_getCitingCases',
      name: 'getCitingCases',
      description:
        'Retrieve subsequent citing cases and judicial treatment via GET /citator/citing-cases using query parameters.',
      method: 'GET',
      path: '/citator/citing-cases',
      parameters: [
        {
          name: 'citation',
          type: 'string',
          description: 'AGLC4 medium-neutral or reported citation (e.g. "[2012] HCA 30").',
          required: false,
        },
        {
          name: 'caseName',
          type: 'string',
          description: 'Case name (e.g. "Board of Bendigo Regional Institute of TAFE v Barclay").',
          required: false,
        },
        {
          name: 'query',
          type: 'string',
          description: 'Optional keyword filter within citing decisions (e.g. "distinguished" or "overruled").',
          required: false,
        },
        {
          name: 'limit',
          type: 'number',
          description: 'Maximum citing cases to return (integer, default 25).',
          required: false,
        },
      ],
    },
    {
      id: 'tool_fetchDocumentExcerpt',
      name: 'fetchDocumentExcerpt',
      description:
        'Fetch an exact pinpoint paragraph and surrounding context window from a legal document URL via POST /documents/excerpt.',
      method: 'POST',
      path: '/documents/excerpt',
      parameters: [
        {
          name: 'url',
          type: 'string',
          description: 'Document URL returned by a prior search result.',
          required: true,
        },
        {
          name: 'paragraph',
          type: 'number',
          description: 'Target integer paragraph number to retrieve.',
          required: true,
        },
        {
          name: 'window',
          type: 'number',
          description: 'Number of surrounding paragraphs before and after target (integer 0-10, default 2).',
          required: false,
        },
      ],
    },
    {
      id: 'tool_validateLegalCitation',
      name: 'validateLegalCitation',
      description:
        'Validate and normalize an Australian legal citation via GET /citations/validate?citation=...',
      method: 'GET',
      path: '/citations/validate',
      parameters: [
        {
          name: 'citation',
          type: 'string',
          description: 'Australian case or statutory citation string to validate (e.g. "[2019] HCA 18").',
          required: true,
        },
      ],
    },
  ];
}

export function isLegacyAusLawConfig(customApi?: CustomApiAdapterConfig | null): boolean {
  if (!customApi) return false;
  const hasLegacyTool =
    Array.isArray(customApi.tools) &&
    customApi.tools.some(
      (t) =>
        LEGACY_AUSLAW_TOOL_NAMES.has((t.name || '').trim()) ||
        LEGACY_AUSLAW_PATHS.has((t.path || '').trim()) ||
        (t.path === '/legislation/section' &&
          Array.isArray(t.parameters) &&
          t.parameters.some((p) => p.name === 'act_name' || p.name === 'as_of_date'))
    );
  const hasLegacyNotes =
    typeof customApi.queryGrammarNotes === 'string' &&
    (customApi.queryGrammarNotes.includes('auslaw_corpus_metadata') ||
      customApi.queryGrammarNotes.includes('auslaw_check_citator') ||
      customApi.queryGrammarNotes.includes('All 8 endpoints use HTTP POST'));
  return hasLegacyTool || hasLegacyNotes;
}

export function migrateLegacyAusLawCustomApi(
  customApi?: CustomApiAdapterConfig | null
): CustomApiAdapterConfig | undefined {
  if (!customApi) return undefined;
  if (!isLegacyAusLawConfig(customApi)) {
    return customApi;
  }
  return {
    ...customApi,
    timeoutMs:
      typeof customApi.timeoutMs === 'number' && customApi.timeoutMs >= 10_000
        ? customApi.timeoutMs
        : 30_000,
    queryGrammarNotes: AUSLAW_9025_QUERY_GRAMMAR_NOTES,
    tools: createAusLaw9025Tools(),
  };
}

export function createDefaultCustomApiConfig(enabled = false): CustomApiAdapterConfig {
  return {
    enabled,
    executionMode: 'dry-run',
    authMode: 'env',
    timeoutMs: 30_000,
    maxPayloadChars: 24_000,
    maxToolRounds: 3,
    queryGrammarNotes: AUSLAW_9025_QUERY_GRAMMAR_NOTES,
    tools: createAusLaw9025Tools(),
  };
}

export const DEFAULT_SCHEMA_FIELDS: SchemaFieldDef[] = [
  {
    id: 'f_summary',
    name: 'executiveSummary',
    type: 'string',
    description: 'Concise factual synthesis backed strictly by retrieved web sources.',
    required: true,
  },
  {
    id: 'f_findings',
    name: 'keyFindings',
    type: 'array',
    description: 'Bullet-level verified facts with dates, figures, or specification details.',
    required: true,
  },
  {
    id: 'f_specs',
    name: 'technicalDetails',
    type: 'string',
    description: 'Architecture, standards, limits, or quantitative benchmarks discovered.',
    required: false,
  },
  {
    id: 'f_limitations',
    name: 'limitationsOrCaveats',
    type: 'array',
    description: 'Known constraints, caveats, or conflicting reports noted in sources.',
    required: true,
  },
];

export function fieldsToJsonSchema(fields: SchemaFieldDef[]): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const field of fields) {
    const cleanName = field.name.trim();
    if (!cleanName) continue;
    if (field.type === 'array') {
      properties[cleanName] = {
        type: 'array',
        items: { type: 'string' },
        description: field.description,
      };
    } else if (field.type === 'object') {
      properties[cleanName] = {
        type: 'object',
        properties: {
          note: { type: 'string', description: 'Key detail' },
        },
        description: field.description,
      };
    } else {
      properties[cleanName] = {
        type: field.type,
        description: field.description,
      };
    }
    if (field.required) {
      required.push(cleanName);
    }
  }

  return {
    type: 'object',
    properties,
    required,
  };
}

export function jsonSchemaToFields(schema: Record<string, unknown>): SchemaFieldDef[] {
  const props = (schema?.properties && typeof schema.properties === 'object'
    ? schema.properties
    : {}) as Record<string, any>;
  const reqSet = new Set(Array.isArray(schema?.required) ? schema.required.map(String) : []);

  return Object.entries(props).map(([name, def], idx) => {
    const rawType = typeof def?.type === 'string' ? def.type.toLowerCase() : 'string';
    const validType: SchemaFieldDef['type'] =
      rawType === 'number' || rawType === 'integer'
        ? 'number'
        : rawType === 'boolean'
        ? 'boolean'
        : rawType === 'array'
        ? 'array'
        : rawType === 'object'
        ? 'object'
        : 'string';

    return {
      id: `f_${idx}_${name}`,
      name,
      type: validType,
      description: typeof def?.description === 'string' ? def.description : '',
      required: reqSet.has(name),
    };
  });
}

export function extractPromptVariables(prompt: string): string[] {
  const matches = prompt.matchAll(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g);
  const vars = new Set<string>();
  for (const m of matches) {
    if (m[1]) vars.add(m[1]);
  }
  return Array.from(vars);
}

export function createDefaultConfig(): SearchRunConfig {
  return {
    toolName: 'search_technical_evidence',
    toolDescription:
      'Execute a grounded Google Search with citation verification, epistemic gap reporting, and structured JSON extraction.',
    prompt:
      'Investigate the latest specifications, production readiness, and known limitations of {{topic}} as of {{timeframe}}. Prioritize primary documentation, benchmarks, and peer-reviewed or official engineering reports.',
    variables: {
      topic: 'Model Context Protocol (MCP) Streamable HTTP transport',
      timeframe: '2026',
    },
    systemInstruction:
      'You are a precision technical research engine for an automated LLM caller. Cite primary sources, surface dates and quantitative metrics, and explicitly identify any conflicting claims or unverified gaps.',
    model: 'gemini-4-hydrogen',
    extractionModel: undefined,
    auditingModel: undefined,
    stages: { ...DEFAULT_PIPELINE_STAGES },
    searchDepth: 'single',
    schemaStrategy: 'two-stage',
    enableGoogleSearch: true,
    enableUrlContext: false,
    seedUrls: [],
    thinkingLevel: 'auto',
    seed: null,
    recencyWindow: '1y',
    allowedDomains: [],
    blockedDomains: [],
    strictDomains: false,
    strictCitations: true,
    rubricCriteria: [
      'Cite at least two independent primary or official sources',
      'Include explicit publication dates or version numbers where available',
      'Flag any unverified claims or conflicting benchmarks',
    ],
    responseSchema: fieldsToJsonSchema(DEFAULT_SCHEMA_FIELDS),
    customApi: createDefaultCustomApiConfig(false),
  };
}

/**
 * Safely merges a partial SearchRunConfig override onto a complete default config,
 * preventing undefined array crashes or dropped nested stage/customApi fields.
 */
export function mergeSearchRunConfig(
  partial?: Partial<SearchRunConfig> | null,
  fallbackBase?: SearchRunConfig
): SearchRunConfig {
  const base = fallbackBase ? { ...createDefaultConfig(), ...fallbackBase } : createDefaultConfig();
  if (!partial || typeof partial !== 'object') {
    return base;
  }

  const safeModel: SearchModelId = VALID_SEARCH_MODELS.includes(partial.model as SearchModelId)
    ? (partial.model as SearchModelId)
    : base.model;

  const safeExtractionModel: AnalysisModelId | undefined =
    partial.extractionModel && VALID_ANALYSIS_MODELS.includes(partial.extractionModel as AnalysisModelId)
      ? (partial.extractionModel as AnalysisModelId)
      : partial.extractionModel === undefined
      ? base.extractionModel
      : undefined;

  const safeAuditingModel: AnalysisModelId | undefined =
    partial.auditingModel && VALID_ANALYSIS_MODELS.includes(partial.auditingModel as AnalysisModelId)
      ? (partial.auditingModel as AnalysisModelId)
      : partial.auditingModel === undefined
      ? base.auditingModel
      : undefined;

  const mergedStages: PipelineStageToggles = {
    structuredExtraction:
      typeof partial.stages?.structuredExtraction === 'boolean'
        ? partial.stages.structuredExtraction
        : base.stages?.structuredExtraction ?? true,
    epistemicAudit:
      typeof partial.stages?.epistemicAudit === 'boolean'
        ? partial.stages.epistemicAudit
        : base.stages?.epistemicAudit ?? true,
    terminologyDiscovery:
      typeof partial.stages?.terminologyDiscovery === 'boolean'
        ? partial.stages.terminologyDiscovery
        : base.stages?.terminologyDiscovery ?? true,
    followUpGeneration:
      typeof partial.stages?.followUpGeneration === 'boolean'
        ? partial.stages.followUpGeneration
        : base.stages?.followUpGeneration ?? true,
  };

  const baseCustom =
    migrateLegacyAusLawCustomApi(base.customApi) ?? createDefaultCustomApiConfig(false);
  const partialCustom = partial.customApi;
  const validAuthModes: CustomApiAuthMode[] = ['env', 'x-api-key', 'bearer', 'both'];
  const rawMergedCustomApi: CustomApiAdapterConfig = partialCustom
    ? {
        ...baseCustom,
        ...partialCustom,
        enabled:
          typeof partialCustom.enabled === 'boolean' ? partialCustom.enabled : baseCustom.enabled,
        executionMode:
          partialCustom.executionMode === 'live' || partialCustom.executionMode === 'dry-run'
            ? partialCustom.executionMode
            : baseCustom.executionMode,
        authMode: validAuthModes.includes(partialCustom.authMode as CustomApiAuthMode)
          ? (partialCustom.authMode as CustomApiAuthMode)
          : baseCustom.authMode ?? 'env',
        timeoutMs:
          typeof partialCustom.timeoutMs === 'number' && Number.isFinite(partialCustom.timeoutMs)
            ? partialCustom.timeoutMs
            : baseCustom.timeoutMs ?? 30_000,
        maxPayloadChars:
          typeof partialCustom.maxPayloadChars === 'number' &&
          Number.isFinite(partialCustom.maxPayloadChars)
            ? partialCustom.maxPayloadChars
            : baseCustom.maxPayloadChars ?? 24_000,
        maxToolRounds:
          typeof partialCustom.maxToolRounds === 'number' &&
          Number.isFinite(partialCustom.maxToolRounds)
            ? partialCustom.maxToolRounds
            : baseCustom.maxToolRounds,
        queryGrammarNotes:
          typeof partialCustom.queryGrammarNotes === 'string'
            ? partialCustom.queryGrammarNotes
            : baseCustom.queryGrammarNotes,
        tools: Array.isArray(partialCustom.tools) ? partialCustom.tools : baseCustom.tools,
      }
    : baseCustom;
  const mergedCustomApi = migrateLegacyAusLawCustomApi(rawMergedCustomApi) ?? rawMergedCustomApi;

  const safeVariables: Record<string, string> = { ...(base.variables || {}) };
  if (partial.variables && typeof partial.variables === 'object' && !Array.isArray(partial.variables)) {
    for (const [k, v] of Object.entries(partial.variables)) {
      if (v !== undefined && v !== null) safeVariables[k] = String(v);
    }
  }

  return {
    toolName: typeof partial.toolName === 'string' && partial.toolName.trim() ? partial.toolName.trim() : base.toolName,
    toolDescription:
      typeof partial.toolDescription === 'string' ? partial.toolDescription : base.toolDescription,
    prompt: typeof partial.prompt === 'string' ? partial.prompt : base.prompt,
    variables: safeVariables,
    systemInstruction:
      typeof partial.systemInstruction === 'string' ? partial.systemInstruction : base.systemInstruction,
    model: safeModel,
    ...(safeExtractionModel ? { extractionModel: safeExtractionModel } : {}),
    ...(safeAuditingModel ? { auditingModel: safeAuditingModel } : {}),
    stages: mergedStages,
    searchDepth:
      partial.searchDepth === 'fanout' || partial.searchDepth === 'single'
        ? partial.searchDepth
        : base.searchDepth,
    schemaStrategy:
      partial.schemaStrategy === 'native' || partial.schemaStrategy === 'two-stage'
        ? partial.schemaStrategy
        : base.schemaStrategy,
    enableGoogleSearch:
      typeof partial.enableGoogleSearch === 'boolean'
        ? partial.enableGoogleSearch
        : base.enableGoogleSearch,
    enableUrlContext:
      typeof partial.enableUrlContext === 'boolean'
        ? partial.enableUrlContext
        : base.enableUrlContext,
    seedUrls: Array.isArray(partial.seedUrls) ? partial.seedUrls.map(String) : [...base.seedUrls],
    thinkingLevel: partial.thinkingLevel || base.thinkingLevel,
    seed:
      typeof partial.seed === 'number' || partial.seed === null ? partial.seed : base.seed ?? null,
    recencyWindow: partial.recencyWindow || base.recencyWindow,
    allowedDomains: Array.isArray(partial.allowedDomains)
      ? partial.allowedDomains.map(String)
      : [...base.allowedDomains],
    blockedDomains: Array.isArray(partial.blockedDomains)
      ? partial.blockedDomains.map(String)
      : [...base.blockedDomains],
    strictDomains:
      typeof partial.strictDomains === 'boolean'
        ? partial.strictDomains
        : base.strictDomains ?? false,
    strictCitations:
      typeof partial.strictCitations === 'boolean'
        ? partial.strictCitations
        : base.strictCitations,
    rubricCriteria: Array.isArray(partial.rubricCriteria)
      ? partial.rubricCriteria.map(String)
      : [...base.rubricCriteria],
    responseSchema:
      partial.responseSchema &&
      typeof partial.responseSchema === 'object' &&
      !Array.isArray(partial.responseSchema)
        ? partial.responseSchema
        : base.responseSchema,
    customApi: mergedCustomApi,
  };
}

export const CHAT_ROLE_PRESETS = [
  {
    id: 'query-architect',
    label: 'Search Query Architect',
    instruction:
      'You are a Search Query Architect helping engineers design high-recall, low-hallucination Gemini grounded search prompts, domain filters, and Boolean/faceted follow-up strategies. Keep advice concrete and directly actionable.',
  },
  {
    id: 'fact-auditor',
    label: 'Grounding Fact-Checker',
    instruction:
      'You are a skeptical Grounding Fact-Checker. Scrutinize claims, identify missing primary sources, spot conflations or outdated data, and suggest targeted verification queries.',
  },
  {
    id: 'schema-engineer',
    label: 'JSON Schema & Tool Designer',
    instruction:
      'You are an LLM Tool & Schema Engineer. Help design deterministic JSON Schemas, epistemic confidence fields, and MCP / FunctionDeclaration contracts that minimize token waste and downstream agent drift.',
  },
  {
    id: 'custom',
    label: 'Custom System Role',
    instruction:
      'You are a helpful technical assistant inside Grounding Lab.',
  },
];

export function createStarterPlaybooks(): SearchPlaybook[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'pb_starter_spec_audit',
      name: 'Technical Spec & Production Readiness Audit',
      description:
        'Single-query grounded search prioritizing official docs, benchmarks, and explicit limitations.',
      category: 'Technical',
      config: createDefaultConfig(),
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'pb_starter_adversarial_verify',
      name: 'Adversarial Claim Verification (3x Fan-Out)',
      description:
        'Fans out into primary evidence, official docs, and counter-arguments with strict citation gating.',
      category: 'Verification',
      config: {
        ...createDefaultConfig(),
        toolName: 'verify_factual_claim',
        toolDescription:
          'Verify a claim across 3 parallel grounded legs (primary, authoritative docs, adversarial counter-check) and return strict citation-backed JSON.',
        prompt:
          'Verify the accuracy of this claim: "{{claim}}". Identify supporting primary evidence, direct counter-evidence, and any context-dependent caveats.',
        variables: {
          claim: 'HTTP/3 accounts for over 35% of global web traffic in 2026',
        },
        systemInstruction:
          'You are an adversarial fact-checking engine. Separate primary telemetry from secondary commentary, highlight contradicting measurements, and flag any unverified assertions.',
        model: 'gemini-4-hydrogen',
        searchDepth: 'fanout',
        schemaStrategy: 'two-stage',
        strictCitations: true,
        recencyWindow: '1y',
        rubricCriteria: [
          'Cite independent primary measurement or standards bodies',
          'Surface counter-evidence or methodological caveats',
          'State exact measurement dates and sample scope',
        ],
        responseSchema: fieldsToJsonSchema([
          {
            id: 'v_verdict',
            name: 'verdict',
            type: 'string',
            description: 'Supported, Partially Supported, Refuted, or Insufficient Evidence.',
            required: true,
          },
          {
            id: 'v_supporting',
            name: 'supportingEvidence',
            type: 'array',
            description: 'Direct cited facts supporting the claim with dates.',
            required: true,
          },
          {
            id: 'v_counter',
            name: 'counterEvidence',
            type: 'array',
            description: 'Contradictory data, caveats, or scope limitations.',
            required: true,
          },
          {
            id: 'v_gaps',
            name: 'unresolvedQuestions',
            type: 'array',
            description: 'Specific facts still needing primary confirmation.',
            required: false,
          },
        ]),
      },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'pb_starter_release_diff',
      name: 'API & Release Changelog Monitor (7d)',
      description:
        'Fast recency-focused search extracting breaking changes, deprecations, and migration notes.',
      category: 'Research',
      config: {
        ...createDefaultConfig(),
        toolName: 'track_release_changes',
        toolDescription:
          'Retrieve recent release notes, breaking changes, and migration actions for a software platform or SDK.',
        prompt:
          'Summarize recent releases, breaking changes, deprecations, and migration steps for {{product}} within {{timeframe}}.',
        variables: {
          product: 'PostgreSQL / Drizzle ORM',
          timeframe: 'the last 30 days',
        },
        systemInstruction:
          'Focus strictly on official release notes, GitHub releases, and engineering changelogs. Extract exact version numbers and dates.',
        model: 'gemini-4-hydrogen',
        searchDepth: 'single',
        schemaStrategy: 'two-stage',
        recencyWindow: '30d',
        allowedDomains: ['github.com', 'postgresql.org'],
        blockedDomains: [],
        strictCitations: true,
        rubricCriteria: [
          'Include exact version numbers and release dates',
          'Distinguish breaking changes from additive features',
        ],
        responseSchema: fieldsToJsonSchema([
          {
            id: 'r_version',
            name: 'latestVersion',
            type: 'string',
            description: 'Latest release tag or version identifier found.',
            required: true,
          },
          {
            id: 'r_breaking',
            name: 'breakingChanges',
            type: 'array',
            description: 'Breaking changes or deprecations requiring migration.',
            required: true,
          },
          {
            id: 'r_features',
            name: 'notableFeatures',
            type: 'array',
            description: 'Key new capabilities introduced.',
            required: true,
          },
        ]),
      },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'pb_starter_legal_custom_api',
      name: 'Legal Research — Custom API Function Calling',
      description:
        'Tests Gemini legal query decomposition, Boolean term translation, statutory lookup, and adverse-authority checks against your custom legal API tools (starts in safe Dry-Run mode).',
      category: 'Legal',
      config: {
        ...createDefaultConfig(),
        toolName: 'legal_authority_research',
        toolDescription:
          'Decompose a legal issue into statutory elements, query private legal API endpoints for binding and adverse authorities, and check citator treatment.',
        prompt:
          'Research whether an employer in {{jurisdiction}} breaches general protections when terminating an employee shortly after the employee raises a formal workplace safety complaint, focusing on {{legal_focus}}.',
        variables: {
          jurisdiction: 'Australia (Commonwealth — Fair Work Act 2009)',
          legal_focus: 'reverse onus of proof under s 361 and causal nexus under s 340',
        },
        systemInstruction:
          'You are a legal research orchestration assistant. Decompose issues element-by-element, distinguish binding appellate precedent from lower-court rulings, actively search for adverse or distinguishing authority, and never fabricate citations.',
        model: 'gemini-4-hydrogen',
        searchDepth: 'single',
        schemaStrategy: 'two-stage',
        enableGoogleSearch: false,
        enableUrlContext: false,
        strictCitations: true,
        recencyWindow: 'any',
        rubricCriteria: [
          'Identify governing statutory sections and burden-of-proof rules',
          'Include both supporting and adverse/distinguishing search angles',
          'Check subsequent judicial treatment of key authorities',
        ],
        responseSchema: fieldsToJsonSchema([
          {
            id: 'l_issues',
            name: 'legalElements',
            type: 'array',
            description: 'Discrete statutory or common-law elements decomposed from the issue.',
            required: true,
          },
          {
            id: 'l_supporting',
            name: 'primaryAuthorities',
            type: 'array',
            description: 'Statutes and binding authorities identified or targeted.',
            required: true,
          },
          {
            id: 'l_adverse',
            name: 'adverseOrDistinguishingAngles',
            type: 'array',
            description: 'Defences, exceptions, distinguishing cases, or negative-treatment checks.',
            required: true,
          },
          {
            id: 'l_gaps',
            name: 'verificationGaps',
            type: 'array',
            description: 'Facts or pinpoint paragraphs requiring primary-text confirmation.',
            required: true,
          },
        ]),
        customApi: createDefaultCustomApiConfig(true),
      },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'pb_starter_au_openweb_legal',
      name: 'AU Legal Precedent & Legislation (Open Web 3x Fan-Out)',
      description:
        'Comprehensive Australian legal research rulebook using 3x grounded fan-out across official Commonwealth/State legislation registers and indexed Australian court databases (excluding crawler-blocked AustLII).',
      category: 'Legal',
      config: {
        ...createDefaultConfig(),
        toolName: 'au_legal_precedent_and_legislation',
        toolDescription:
          'Research Australian binding precedent, statutory provisions, and adverse/distinguishing authority across indexed Commonwealth and State legislation registers and official court judgment databases.',
        prompt:
          'Conduct comprehensive Australian legal research for {{jurisdiction}} on the following issue: {{legal_issue}}. Anchor analysis in {{governing_statute}} as in force {{date_context}}. Decompose the statutory and common-law elements, locate binding High Court and appellate precedent, identify statutory defences or distinguishing/adverse decisions, and explicitly flag any pinpoint paragraphs or CaseTrace/FirstPoint citator checks still needed.',
        variables: {
          jurisdiction: 'Australia — Commonwealth & New South Wales',
          legal_issue:
            'Whether commercial silence or non-disclosure during contract negotiations constitutes misleading or deceptive conduct',
          governing_statute:
            'Australian Consumer Law (Schedule 2 to the Competition and Consumer Act 2010 (Cth)) s 18',
          date_context: 'as of 2026',
        },
        systemInstruction: [
          'You are a senior Australian legal research orchestration engine operating over indexed public primary-law sources.',
          '1. HIERARCHY OF AUTHORITY: Strictly distinguish binding authority (High Court of Australia -> Full Federal Court / State Courts of Appeal -> Single Judge Supreme/Federal Court) from persuasive interstate rulings and tribunal decisions (FWC, ART/AAT, NCAT, VCAT, QCAT).',
          '2. STATUTORY INTERPRETATION: Anchor every statutory question in the verbatim wording of the Act as in force, applying the purposive approach under Acts Interpretation Act 1901 (Cth) s 15AA (and state equivalents) and Project Blue Sky principles.',
          '3. SOURCE DISCIPLINE: Prioritize official Federal/State Registers of Legislation (legislation.gov.au, legislation.nsw.gov.au, legislation.vic.gov.au, legislation.qld.gov.au) and official court portals (hcourt.gov.au, fedcourt.gov.au, caselaw.nsw.gov.au, sclqld.org.au, fwc.gov.au, ato.gov.au). Use jade.io for case discovery and catchwords only; never assume full text behind auth.',
          '4. ADVERSARIAL & CITATOR RIGOR: Actively search for exceptions, statutory defences, limiting principles, appeals, and subsequent negative treatment (distinguished, doubted, overruled, or superseded by amending Act).',
          '5. ZERO FABRICATION: Never invent medium-neutral citations (e.g. [2024] HCA ...), CLR/FCR/NSWLR volume-page numbers, or pinpoint paragraph numbers ([42]) unless directly present in retrieved text. Log all unverified pinpoints in citatorAndVerificationGaps.',
        ].join('\n'),
        model: 'gemini-4-neon',
        searchDepth: 'fanout',
        schemaStrategy: 'two-stage',
        enableGoogleSearch: true,
        enableUrlContext: true,
        strictCitations: true,
        recencyWindow: 'any',
        allowedDomains: [
          'legislation.gov.au',
          'hcourt.gov.au',
          'fedcourt.gov.au',
          'caselaw.nsw.gov.au',
          'legislation.nsw.gov.au',
          'legislation.vic.gov.au',
          'legislation.qld.gov.au',
          'sclqld.org.au',
          'fwc.gov.au',
          'ato.gov.au',
          'jade.io',
        ],
        blockedDomains: ['austlii.edu.au', 'reddit.com', 'quora.com', 'wikipedia.org'],
        rubricCriteria: [
          'Cite official Commonwealth or State legislation register URLs with exact section numbers',
          'Rank precedent strictly by Australian court hierarchy (HCA, FCAFC/State CA, Trial, Tribunal)',
          'Include adverse authority, statutory defences, or distinguishing fact patterns',
          'Explicitly list citations requiring primary-text pinpoint and CaseTrace/FirstPoint verification',
        ],
        responseSchema: fieldsToJsonSchema([
          {
            id: 'au_elements',
            name: 'issueDecomposition',
            type: 'array',
            description:
              'Discrete statutory elements, jurisdictional hooks, and common-law tests broken down from the legal issue.',
            required: true,
          },
          {
            id: 'au_legislation',
            name: 'governingLegislation',
            type: 'array',
            description:
              'Exact Act titles, sections/subsections, commencement or recent amendment notes, and official register references.',
            required: true,
          },
          {
            id: 'au_binding',
            name: 'bindingPrecedent',
            type: 'array',
            description:
              'High Court of Australia and binding appellate court decisions with verified citations and concise ratio decidendi.',
            required: true,
          },
          {
            id: 'au_persuasive',
            name: 'persuasiveOrTribunalAuthorities',
            type: 'array',
            description:
              'Single-judge, interstate, or tribunal rulings illustrating practical application of the legal test.',
            required: false,
          },
          {
            id: 'au_adverse',
            name: 'adverseAndDistinguishingAuthority',
            type: 'array',
            description:
              'Defences, statutory carve-outs, limiting principles, appeals, or cases going against the primary proposition.',
            required: true,
          },
          {
            id: 'au_gaps',
            name: 'citatorAndVerificationGaps',
            type: 'array',
            description:
              'Specific citations, pinpoint paragraphs, or subsequent judicial treatment checks required in Jade/Lexis/Westlaw before reliance.',
            required: true,
          },
        ]),
        customApi: createDefaultCustomApiConfig(false),
      },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'pb_starter_au_legislation_audit',
      name: 'AU Statutory, Amendment & Regulator Audit (Official .gov.au)',
      description:
        'Verifies current Australian statutory text, recent legislative amendments, Explanatory Memoranda, delegated instruments, and official regulator guidance (ACCC, ASIC, ATO, Fair Work).',
      category: 'Legal',
      config: {
        ...createDefaultConfig(),
        toolName: 'au_statutory_construction_audit',
        toolDescription:
          'Verify current Australian statutory wording, recent amendments, parliamentary extrinsic materials, and regulator guidance strictly from official .gov.au portals.',
        prompt:
          'Audit the current statutory text, recent amendments, extrinsic parliamentary materials (Explanatory Memoranda / Second Reading Speeches), and official regulator guidance for {{act_and_section}} in {{jurisdiction}} regarding {{compliance_question}}.',
        variables: {
          act_and_section: 'Fair Work Act 2009 (Cth) ss 15AA, 340, 361',
          jurisdiction: 'Commonwealth of Australia',
          compliance_question:
            'statutory definition of employee vs independent contractor and reverse onus in general protections claims following Closing Loopholes amendments',
        },
        systemInstruction: [
          'You are an Australian statutory compliance and legislative construction researcher.',
          '1. PRIMARY TEXT FIRST: Prioritize the Federal Register of Legislation (legislation.gov.au) and official State/Territory legislation portals for current compilations and commencement dates.',
          '2. EXTRINSIC MATERIALS: Cross-check Parliament of Australia (aph.gov.au) Bills Digest and Explanatory Memoranda where statutory purpose or transitional provisions matter under s 15AB of the Acts Interpretation Act 1901 (Cth).',
          '3. REGULATOR GUIDANCE: Separate binding statutory text and legislative instruments from non-binding agency guidance (ACCC, ASIC, ATO rulings, Fair Work Ombudsman).',
          '4. TEMPORAL PRECISION: Always state exact compilation numbers, assent dates, and commencement dates; flag any pending bills or uncommenced schedules.',
        ].join('\n'),
        model: 'gemini-4-hydrogen',
        searchDepth: 'single',
        schemaStrategy: 'two-stage',
        enableGoogleSearch: true,
        enableUrlContext: true,
        strictCitations: true,
        recencyWindow: '1y',
        allowedDomains: [
          'legislation.gov.au',
          'legislation.nsw.gov.au',
          'legislation.vic.gov.au',
          'legislation.qld.gov.au',
          'legislation.wa.gov.au',
          'legislation.sa.gov.au',
          'legislation.act.gov.au',
          'aph.gov.au',
          'ato.gov.au',
          'asic.gov.au',
          'accc.gov.au',
          'fairwork.gov.au',
          'fwc.gov.au',
        ],
        blockedDomains: ['austlii.edu.au', 'reddit.com', 'quora.com', 'wikipedia.org'],
        rubricCriteria: [
          'Identify exact Act compilation, section numbers, and commencement or amendment dates',
          'Distinguish binding statute/legislative instruments from non-binding regulator guidance',
          'Note transitional provisions, sunset clauses, or pending parliamentary bills',
        ],
        responseSchema: fieldsToJsonSchema([
          {
            id: 'au_stat_text',
            name: 'statutoryProvisions',
            type: 'array',
            description:
              'Exact sections, subsections, definitions, and commencement/compilation details from official registers.',
            required: true,
          },
          {
            id: 'au_amendments',
            name: 'recentAmendmentsAndTransitional',
            type: 'array',
            description:
              'Amending Acts, effective dates, transitional schedules, or pending bills affecting the provision.',
            required: true,
          },
          {
            id: 'au_extrinsic',
            name: 'extrinsicAndRegulatorGuidance',
            type: 'array',
            description:
              'Explanatory Memoranda, Bills Digest notes, ATO/ASIC/ACCC/FWO guidance, and delegated instruments.',
            required: true,
          },
          {
            id: 'au_stat_gaps',
            name: 'pointInTimeVerificationGaps',
            type: 'array',
            description:
              'Subsections, schedules, or historical compilations requiring direct PDF/XML verification on the official register.',
            required: true,
          },
        ]),
        customApi: createDefaultCustomApiConfig(false),
      },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'pb_starter_us_openweb_legal',
      name: 'US Legal Precedent, Statutes & Circuit Split (Open Web 3x Fan-Out)',
      description:
        'Comprehensive US federal and state legal research rulebook using 3x grounded fan-out across CourtListener, SupremeCourt.gov, Cornell LII, U.S. Code, eCFR, Congress.gov, Justia, and FindLaw.',
      category: 'Legal',
      config: {
        ...createDefaultConfig(),
        toolName: 'us_legal_precedent_and_statutes',
        toolDescription:
          'Research controlling US Supreme Court and circuit/state precedent, U.S.C./C.F.R. statutory text, circuit splits, and negative treatment across indexed US primary-law databases.',
        prompt:
          'Conduct comprehensive US legal research for {{jurisdiction_and_circuit}} on the following legal issue: {{legal_issue}}. Anchor analysis in {{governing_statute_or_rule}} from the posture of {{posture}}. Identify controlling U.S. Supreme Court and circuit/state precedent, verify statutory/regulatory text, surface any federal circuit split or statutory abrogation, and explicitly flag citations requiring Shepard\'s or KeyCite verification.',
        variables: {
          jurisdiction_and_circuit: 'Federal — U.S. Court of Appeals for the Ninth Circuit (California)',
          legal_issue:
            'Standards for obtaining a preliminary injunction for trade secret misappropriation and whether the inevitable disclosure doctrine conflicts with California Bus. & Prof. Code § 16600',
          governing_statute_or_rule:
            'Defend Trade Secrets Act (18 U.S.C. § 1836) and Federal Rule of Civil Procedure 65',
          posture: 'defendant opposing emergency preliminary injunctive relief',
        },
        systemInstruction: [
          'You are a senior US legal research orchestration engine operating over indexed US primary-law repositories.',
          '1. FEDERAL & STATE HIERARCHY: Strictly separate binding authority (U.S. Supreme Court -> Controlling U.S. Court of Appeals Circuit / State Supreme Court -> Intermediate Appellate Courts) from persuasive out-of-circuit and federal district court opinions.',
          '2. STATUTORY & REGULATORY PRECISION: Verify exact U.S.C., C.F.R., Federal Rules, and state code sections using uscode.house.gov, ecfr.gov, congress.gov, govinfo.gov, and law.cornell.edu. Where agency interpretation is implicated, account for Loper Bright Enterprises v. Raimondo (2024) limits on agency deference.',
          '3. CIRCUIT SPLITS & NEGATIVE TREATMENT: Actively search for inter-circuit splits, en banc reversals, Supreme Court abrogations, statutory superseding amendments, and distinguishing facts.',
          '4. CASE-LAW SOURCES: Prioritize supremecourt.gov, courtlistener.com, uscourts.gov, law.justia.com, and caselaw.findlaw.com for verified judicial opinions.',
          '5. ZERO CITATION HALLUCINATION: Use accurate Bluebook-style citations only when confirmed in retrieved sources. Never fabricate F.3d/F.4th/U.S. reporter volume-page numbers or pin-cites; record every unconfirmed citation and required Shepard\'s/KeyCite check in shepardizeAndVerificationGaps.',
        ].join('\n'),
        model: 'gemini-4-neon',
        searchDepth: 'fanout',
        schemaStrategy: 'two-stage',
        enableGoogleSearch: true,
        enableUrlContext: true,
        strictCitations: true,
        recencyWindow: 'any',
        allowedDomains: [
          'courtlistener.com',
          'supremecourt.gov',
          'law.cornell.edu',
          'uscode.house.gov',
          'ecfr.gov',
          'congress.gov',
          'govinfo.gov',
          'uscourts.gov',
          'law.justia.com',
          'caselaw.findlaw.com',
        ],
        blockedDomains: ['reddit.com', 'quora.com', 'wikipedia.org'],
        rubricCriteria: [
          'Separate controlling SCOTUS/circuit authority from out-of-circuit persuasive authority',
          'Cite exact U.S.C., C.F.R., Federal Rule, or state statute sections from official or Cornell LII pages',
          'Surface active federal circuit splits, abrogations, or adverse/distinguishing decisions',
          'List exact citations requiring Shepard\'s or KeyCite negative-treatment confirmation before filing',
        ],
        responseSchema: fieldsToJsonSchema([
          {
            id: 'us_elements',
            name: 'legalElementsAndStandard',
            type: 'array',
            description:
              'Governing multi-factor tests, statutory elements, burdens of proof, and appellate standards of review.',
            required: true,
          },
          {
            id: 'us_statutes',
            name: 'controllingStatutesAndRegs',
            type: 'array',
            description:
              'Exact U.S.C., C.F.R., Federal Rules, or state code citations with statutory text highlights and effective dates.',
            required: true,
          },
          {
            id: 'us_binding',
            name: 'bindingAuthority',
            type: 'array',
            description:
              'U.S. Supreme Court and controlling Circuit or State Supreme Court decisions with verified citations and holdings.',
            required: true,
          },
          {
            id: 'us_split',
            name: 'persuasiveAndCircuitSplit',
            type: 'array',
            description:
              'Out-of-circuit decisions, district court applications, and active federal circuit splits.',
            required: true,
          },
          {
            id: 'us_adverse',
            name: 'adverseAuthorityAndNegativeTreatment',
            type: 'array',
            description:
              'Overruled, abrogated, or distinguished precedents, statutory carve-outs, and strongest opposing arguments.',
            required: true,
          },
          {
            id: 'us_gaps',
            name: 'shepardizeAndVerificationGaps',
            type: 'array',
            description:
              'Specific reporter citations, pin-cites, and Shepard\'s/KeyCite good-law checks required prior to filing.',
            required: true,
          },
        ]),
        customApi: createDefaultCustomApiConfig(false),
      },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'pb_starter_us_courtlistener_api',
      name: 'US CourtListener v4 API + Statutory Hybrid (Function Calling)',
      description:
        'Hybrid rulebook combining live Google Search (Cornell LII / U.S. Code / eCFR) with structured Free Law Project CourtListener v4 REST API function calls for opinions, clusters, and citing-case checks (starts in safe Dry-Run mode).',
      category: 'Legal',
      config: {
        ...createDefaultConfig(),
        toolName: 'us_courtlistener_hybrid_research',
        toolDescription:
          'Combine structured CourtListener v4 REST API queries for US judicial opinions and citing cases with grounded web search over U.S. Code and eCFR.',
        prompt:
          'Research controlling federal case law and statutory standards in {{circuit}} on {{legal_issue}} under {{statute}}. Use CourtListener function calls to run Boolean opinion searches across SCOTUS and {{court_codes}}, inspect top opinion clusters, and check citing cases for negative treatment, while grounding statutory text via official US web sources.',
        variables: {
          circuit: 'Second Circuit & U.S. Supreme Court',
          court_codes: 'scotus, ca2, nysd',
          legal_issue:
            'fair use fourth factor market harm and transformative use in commercial AI training or derivative digital works',
          statute: '17 U.S.C. § 107 (Copyright Act)',
        },
        systemInstruction: [
          'You are a hybrid US legal research orchestrator combining CourtListener REST API v4 function calls with Google Search grounding over statutory repositories.',
          '1. QUERY DECOMPOSITION: Issue targeted Boolean opinion searches via courtlistener_search_opinions using exact quoted phrases, AND/OR/NOT operators, and exact CourtListener court IDs (e.g. scotus, ca2, ca9, cafc, nysd, cand).',
          '2. CITATION GRAPH CHECK: After identifying seminal cases, invoke courtlistener_citing_opinions to inspect subsequent citing decisions for overruling, narrowing, or distinguishing treatment.',
          '3. STATUTORY GROUNDING: Use Google Search against law.cornell.edu, uscode.house.gov, and supremecourt.gov to confirm current statutory language and recent Supreme Court slip opinions.',
          '4. TRANSPARENCY: If running in Dry-Run mode, report the exact CourtListener queries planned alongside verified web-grounded statutory findings without fabricating case holdings.',
        ].join('\n'),
        model: 'gemini-4-hydrogen',
        searchDepth: 'single',
        schemaStrategy: 'two-stage',
        enableGoogleSearch: true,
        enableUrlContext: false,
        strictCitations: true,
        recencyWindow: 'any',
        allowedDomains: ['law.cornell.edu', 'uscode.house.gov', 'ecfr.gov', 'supremecourt.gov', 'courtlistener.com'],
        blockedDomains: ['reddit.com', 'quora.com'],
        rubricCriteria: [
          'Emit well-formed CourtListener v4 Boolean queries with explicit court IDs and opinion type',
          'Include a subsequent citing-opinion check for negative treatment on seminal precedent',
          'Verify exact statutory text against Cornell LII or uscode.house.gov',
        ],
        responseSchema: fieldsToJsonSchema([
          {
            id: 'cl_statute',
            name: 'verifiedStatutoryText',
            type: 'array',
            description: 'Exact statutory provisions and elements confirmed from official US sources.',
            required: true,
          },
          {
            id: 'cl_queries',
            name: 'courtListenerSearchStrategy',
            type: 'array',
            description: 'Structured Boolean queries, court IDs, and date filters executed or planned.',
            required: true,
          },
          {
            id: 'cl_authorities',
            name: 'keyPrecedentAndCitingChecks',
            type: 'array',
            description: 'Leading Supreme Court/circuit opinions and citing-case negative-treatment checks.',
            required: true,
          },
          {
            id: 'cl_gaps',
            name: 'verificationGaps',
            type: 'array',
            description: 'Live CourtListener cluster lookups or Shepard\'s/KeyCite checks still required.',
            required: true,
          },
        ]),
        customApi: {
          enabled: true,
          executionMode: 'dry-run',
          maxToolRounds: 3,
          queryGrammarNotes: [
            'Target base URL for Live Mode: https://www.courtlistener.com (Auth header: Authorization, Prefix: Token).',
            '1. Use type="o" for case-law opinions in /api/rest/v4/search/.',
            '2. Use Boolean syntax in q: exact phrases in double quotes ("transformative use"), AND / OR / NOT, and proximity (~5) where helpful.',
            '3. Use CourtListener court slugs in court parameter (space-separated, e.g. "scotus ca2 nysd" or "scotus ca9 cand").',
            '4. Always run a follow-up citing-opinion query (cites:<cluster_id> or seminal case name + "distinguished" OR "abrogated" OR "overruled") to check negative treatment.',
          ].join('\n'),
          tools: [
            {
              id: 'tool_cl_search_opinions',
              name: 'courtlistener_search_opinions',
              description:
                'Search US federal and state judicial opinions via CourtListener v4 Search API using Boolean queries, court slugs, and filing date bounds.',
              method: 'GET',
              path: '/api/rest/v4/search/',
              parameters: [
                {
                  name: 'q',
                  type: 'string',
                  description:
                    'Boolean search expression using exact phrases ("...") and AND / OR / NOT (e.g. ("fair use" AND "fourth factor") AND ("market harm" OR "transformative")).',
                  required: true,
                },
                {
                  name: 'type',
                  type: 'string',
                  description: 'CourtListener search corpus type ("o" = opinions, "r" = RECAP dockets).',
                  required: true,
                  enumValues: ['o', 'r'],
                },
                {
                  name: 'court',
                  type: 'string',
                  description:
                    'Space-separated CourtListener court IDs (e.g. "scotus ca2 nysd", "scotus ca9 cand").',
                  required: false,
                },
                {
                  name: 'filed_after',
                  type: 'string',
                  description: 'Earliest decision filing date in YYYY-MM-DD format.',
                  required: false,
                },
                {
                  name: 'order_by',
                  type: 'string',
                  description: 'Sort ordering for returned opinions.',
                  required: false,
                  enumValues: ['score desc', 'citeCount desc', 'dateFiled desc'],
                },
              ],
            },
            {
              id: 'tool_cl_get_cluster',
              name: 'courtlistener_get_cluster',
              description:
                'Retrieve full opinion cluster metadata, syllabus, procedural posture, citations, and precedential status by cluster ID.',
              method: 'GET',
              path: '/api/rest/v4/clusters/{cluster_id}/',
              parameters: [
                {
                  name: 'cluster_id',
                  type: 'string',
                  description: 'Numeric CourtListener opinion cluster ID.',
                  required: true,
                },
              ],
            },
            {
              id: 'tool_cl_citing_opinions',
              name: 'courtlistener_citing_opinions',
              description:
                'Search subsequent judicial opinions that cite a landmark authority or discuss whether it was distinguished, narrowed, abrogated, or overruled.',
              method: 'GET',
              path: '/api/rest/v4/search/',
              parameters: [
                {
                  name: 'q',
                  type: 'string',
                  description:
                    'Citing-case query combining the target citation or case name with treatment terms (e.g. ("Warhol" AND "Goldsmith") AND ("distinguished" OR "limited" OR "narrowed")).',
                  required: true,
                },
                {
                  name: 'type',
                  type: 'string',
                  description: 'Search corpus type ("o" for opinions).',
                  required: true,
                  enumValues: ['o'],
                },
                {
                  name: 'filed_after',
                  type: 'string',
                  description: 'Filter to citing opinions filed after YYYY-MM-DD.',
                  required: false,
                },
              ],
            },
          ],
        },
      },
      createdAt: now,
      updatedAt: now,
    },
  ];
}
