import crypto from 'crypto';
import { Type } from '@google/genai';
import {
  generateContentWithTimeout,
  getGeminiClient,
  normalizeToGeminiSchema,
  resolveThinkingConfig,
} from './gemini.ts';
import {
  formatCustomToolCallAsQuery,
  runCustomApiFunctionCallingStage,
} from './customApiAdapter.ts';
import { DEFAULT_PIPELINE_STAGES, VALID_ANALYSIS_MODELS, mergeSearchRunConfig } from '../lib/defaults.ts';
import {
  collectStringsFromUnknown,
  extractUniqueResolvedAglc4Citations,
  type Aglc4ContextSource,
} from '../lib/aglc4Resolver.ts';
import {
  JURISDICTION_LABELS,
  normalizeAustralianJurisdiction,
} from '../lib/courtHierarchy.ts';
import { createAuslawClient, resolveAuslawConfig } from './auslawAdapter.ts';
import {
  enrichAndQuarantineWithAuslaw,
  parseStatutoryAuthorityTarget,
  sanitizeQuarantinedAuthoritiesFromPayload,
} from './citatorEnricher.ts';
import type {
  AnalysisModelId,
  AustralianJurisdictionCode,
  AuslawAdapterRunStatus,
  CauseOfActionSpec,
  ClaimCitationMapping,
  CompactLlmEnvelope,
  CustomToolCallTrace,
  DiscoveryReport,
  EpistemicReport,
  EquitableBarOrDefenceSpec,
  EquitableInterestSpec,
  GroundedSourceItem,
  GroundingIntegrityReport,
  JurisdictionalDivergenceSpec,
  LeadingAuthorityRecord,
  LegalClaimType,
  LegalDiscoveryPayload,
  LegalElementSpec,
  LimitationPeriodSpec,
  PipelineStageToggles,
  PrecedentLineageEntry,
  RawApiCallEnvelope,
  RecencyWindow,
  RecommendedSearchItem,
  RemedyAndPrioritySpec,
  ResolvedCitationRecord,
  RubricAuditItem,
  SearchDepthMode,
  SearchModelId,
  SearchRunConfig,
  SearchRunRecord,
  StageBenchmarkMetric,
  StatutoryOverlaySpec,
  UrlVerificationResult,
  VerifiedAuthorityRef,
} from '../types/search.ts';

export function resolveStageModels(config: SearchRunConfig): {
  searchModel: AnalysisModelId;
  extractionModel: AnalysisModelId;
  auditingModel: AnalysisModelId;
} {
  const searchModel: AnalysisModelId =
    config.model === 'deep-research-preview-04-2026' ? 'gemini-4-hydrogen' : config.model;
  const extractionModel: AnalysisModelId = config.extractionModel || searchModel;
  const auditingModel: AnalysisModelId = config.auditingModel || searchModel;
  return { searchModel, extractionModel, auditingModel };
}

export function resolveStageToggles(config: SearchRunConfig): PipelineStageToggles {
  return {
    structuredExtraction:
      config.stages?.structuredExtraction ?? DEFAULT_PIPELINE_STAGES.structuredExtraction,
    epistemicAudit: config.stages?.epistemicAudit ?? DEFAULT_PIPELINE_STAGES.epistemicAudit,
    terminologyDiscovery:
      config.stages?.terminologyDiscovery ?? DEFAULT_PIPELINE_STAGES.terminologyDiscovery,
    followUpGeneration:
      config.stages?.followUpGeneration ?? DEFAULT_PIPELINE_STAGES.followUpGeneration,
  };
}

export function computeConfigFingerprint(config: SearchRunConfig): string {
  const models = resolveStageModels(config);
  const stages = resolveStageToggles(config);
  const stable = JSON.stringify({
    toolName: config.toolName,
    prompt: config.prompt,
    systemInstruction: config.systemInstruction,
    model: config.model,
    extractionModel: models.extractionModel,
    auditingModel: models.auditingModel,
    stages,
    searchDepth: config.searchDepth,
    schemaStrategy: config.schemaStrategy,
    enableGoogleSearch: config.enableGoogleSearch,
    enableUrlContext: config.enableUrlContext,
    recencyWindow: config.recencyWindow,
    allowedDomains: [...(config.allowedDomains || [])].sort(),
    blockedDomains: [...(config.blockedDomains || [])].sort(),
    strictDomains: Boolean(config.strictDomains),
    strictCitations: config.strictCitations,
    rubricCriteria: config.rubricCriteria || [],
    responseSchema: config.responseSchema,
    customApi: config.customApi?.enabled
      ? {
          executionMode: config.customApi.executionMode,
          authMode: config.customApi.authMode || 'env',
          timeoutMs: config.customApi.timeoutMs || 30_000,
          queryGrammarNotes: config.customApi.queryGrammarNotes,
          tools: (config.customApi.tools || []).map((t) => ({
            name: t.name,
            method: t.method,
            path: t.path,
            parameters: t.parameters,
          })),
        }
      : null,
  });
  return crypto.createHash('sha256').update(stable).digest('hex').slice(0, 12);
}

export function interpolatePrompt(prompt: string, variables: Record<string, string>): string {
  return prompt.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, key: string) => {
    const val = variables[key];
    return val !== undefined && val !== '' ? val : `{{${key}}}`;
  });
}

function extractDomain(uri: string, fallbackTitle?: string): string {
  try {
    const parsed = new URL(uri);
    const host = parsed.hostname.replace(/^www\./, '');
    if (host.includes('vertexaisearch.cloud.google.com') && fallbackTitle) {
      return fallbackTitle.replace(/^www\./, '').toLowerCase();
    }
    return host.toLowerCase();
  } catch {
    return (fallbackTitle || 'unknown').toLowerCase();
  }
}

function classifyDomainFilter(
  domain: string,
  allowedDomains: string[],
  blockedDomains: string[]
): 'allowed' | 'blocked' | 'neutral' {
  const normalized = domain.toLowerCase();
  const isBlocked = blockedDomains.some((d) => {
    const clean = d.trim().toLowerCase().replace(/^www\./, '');
    return clean && (normalized === clean || normalized.endsWith(`.${clean}`) || normalized.includes(clean));
  });
  if (isBlocked) return 'blocked';

  if (allowedDomains.length > 0) {
    const isAllowed = allowedDomains.some((d) => {
      const clean = d.trim().toLowerCase().replace(/^www\./, '');
      return clean && (normalized === clean || normalized.endsWith(`.${clean}`) || normalized.includes(clean));
    });
    return isAllowed ? 'allowed' : 'neutral';
  }
  return 'neutral';
}

function sanitizeDomainForSiteOp(domain: string): string {
  return domain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0]
    .replace(/[^a-z0-9.-]/g, '');
}

function buildStrictSiteOperators(config: SearchRunConfig): {
  allowClause: string;
  blockClause: string;
  combined: string;
} {
  const allowed = (config.allowedDomains || [])
    .map(sanitizeDomainForSiteOp)
    .filter(Boolean)
    .slice(0, 12);
  const blocked = (config.blockedDomains || [])
    .map(sanitizeDomainForSiteOp)
    .filter(Boolean)
    .slice(0, 12);

  const allowClause =
    allowed.length === 1
      ? `site:${allowed[0]}`
      : allowed.length > 1
      ? `(${allowed.map((d) => `site:${d}`).join(' OR ')})`
      : '';
  const blockClause = blocked.map((d) => `-site:${d}`).join(' ');
  const combined = [allowClause, blockClause].filter(Boolean).join(' ').trim();
  return { allowClause, blockClause, combined };
}

function applyStrictDomainFilter(
  sources: GroundedSourceItem[],
  claimMappings: ClaimCitationMapping[],
  config: SearchRunConfig
): {
  sources: GroundedSourceItem[];
  claimMappings: ClaimCitationMapping[];
  strippedBlockedSourcesCount: number;
} {
  if (!config.strictDomains) {
    return { sources, claimMappings, strippedBlockedSourcesCount: 0 };
  }

  const keptSources: GroundedSourceItem[] = [];
  const oldToNewIndex = new Map<number, number>();
  let strippedBlockedSourcesCount = 0;

  for (const src of sources) {
    if (src.filterStatus === 'blocked') {
      strippedBlockedSourcesCount += 1;
      continue;
    }
    const nextIdx = keptSources.length;
    oldToNewIndex.set(src.index, nextIdx);
    keptSources.push({ ...src, index: nextIdx });
  }

  const remappedClaims = claimMappings.map((cm) => {
    const nextIndices = Array.from(
      new Set(
        cm.sourceIndices
          .map((oldIdx) => oldToNewIndex.get(oldIdx))
          .filter((v): v is number => v !== undefined)
      )
    );
    return {
      ...cm,
      sourceIndices: nextIndices,
      groundingStatus: nextIndices.length > 0 ? cm.groundingStatus : ('ungrounded' as const),
    };
  });

  return {
    sources: keptSources,
    claimMappings: remappedClaims,
    strippedBlockedSourcesCount,
  };
}

function resolveCitationsServerSide(params: {
  groundedAnswerText: string;
  structuredOutput: unknown;
  claimMappings: ClaimCitationMapping[];
  sources: GroundedSourceItem[];
  discoveries: DiscoveryReport;
}): ResolvedCitationRecord[] {
  const contextSources: Aglc4ContextSource[] = params.sources.map((s) => ({
    index: s.index,
    uri: s.uri,
    title: s.title,
    domain: s.domain,
  }));

  const entries: Array<{ text: string; preferredSourceIndices?: number[] }> = [];
  for (const cm of params.claimMappings) {
    if (cm.claimText) {
      entries.push({ text: cm.claimText, preferredSourceIndices: cm.sourceIndices });
    }
  }
  if (params.groundedAnswerText) {
    entries.push({ text: params.groundedAnswerText });
  }
  if (params.structuredOutput) {
    for (const str of collectCitationEligibleStrings(params.structuredOutput)) {
      entries.push({ text: str });
    }
  }
  for (const ref of params.discoveries?.references || []) {
    const joined = [ref.title, ref.identifier, ref.context].filter(Boolean).join(' ');
    if (joined) entries.push({ text: joined });
  }

  const unique = extractUniqueResolvedAglc4Citations(entries, contextSources);
  return unique.map((c) => {
    const normDomain = (c.source?.domain || '').trim().toLowerCase().replace(/^www\./, '');
    return {
      kind: c.kind,
      raw: c.raw,
      normalized: c.normalized,
      ...(c.year ? { year: c.year } : {}),
      ...(c.courtOrSeries ? { courtOrSeries: c.courtOrSeries } : {}),
      ...(c.numberOrPage ? { numberOrPage: c.numberOrPage } : {}),
      ...(c.statuteTitle ? { statuteTitle: c.statuteTitle } : {}),
      ...(c.jurisdiction ? { jurisdiction: c.jurisdiction } : {}),
      ...(c.pinpoint ? { pinpoint: c.pinpoint } : {}),
      ...(c.precedingCaseHint ? { precedingCaseHint: c.precedingCaseHint } : {}),
      resolved: c.resolved,
      isOfficialDomain: c.isOfficialDomain,
      isGovAu: Boolean(c.resolved && (normDomain === 'gov.au' || normDomain.endsWith('.gov.au'))),
      isJadeIo: Boolean(c.resolved && (normDomain === 'jade.io' || normDomain.endsWith('.jade.io'))),
      matchScore: c.matchScore,
      ...(c.matchReason ? { matchReason: c.matchReason } : {}),
      ...(c.source
        ? {
            source: {
              index: c.source.index + 1,
              title: c.source.title,
              domain: c.source.domain,
              uri: c.source.uri,
            },
          }
        : {}),
    };
  });
}

export function stripAuslawLeadsForSearchRetry(prompt: string): string {
  return prompt
    .replace(/\n*Supplementary local AusLaw :9025 citator leads[^\n]*:[\s\S]*?(?=\n{2,}|$)/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function buildSearchDirectives(config: SearchRunConfig, resolvedPrompt: string): string {
  const parts: string[] = [];

  if (config.strictDomains && config.enableGoogleSearch) {
    const { allowClause, blockClause, combined } = buildStrictSiteOperators(config);
    if (combined) {
      parts.push(
        `CRITICAL GOOGLE SEARCH TOOL CONSTRAINT (strictDomains=true): Every googleSearch query you execute MUST literally include the operator string \`${combined}\` inside the search query itself.${
          allowClause ? ` Restrict results with ${allowClause}.` : ''
        }${
          blockClause ? ` Exclude blocked domains with ${blockClause}.` : ''
        }`
      );
      parts.push(`${resolvedPrompt}\n\nRequired search query operators to append verbatim to every search call: ${combined}`);
    } else {
      parts.push(resolvedPrompt);
    }
  } else {
    parts.push(resolvedPrompt);
  }

  if (config.enableGoogleSearch) {
    parts.push(
      'MANDATORY TOOL INVOCATION: You MUST execute at least one googleSearch tool call on official sources before answering — never answer solely from prompt context or parametric memory.'
    );
  }

  if (config.recencyWindow && config.recencyWindow !== 'any') {
    const windowLabels: Record<string, string> = {
      '24h': 'the past 24 hours',
      '7d': 'the past 7 days',
      '30d': 'the past 30 days',
      '1y': 'the past 12 months',
    };
    parts.push(
      `Timeframe priority: prioritize authoritative sources published within ${
        windowLabels[config.recencyWindow] || config.recencyWindow
      }.`
    );
  }

  if (!config.strictDomains) {
    if (config.allowedDomains.length > 0) {
      parts.push(
        `Preferred/allowlisted source domains: ${config.allowedDomains.join(', ')}. Prioritize evidence from these domains when available.`
      );
    }
    if (config.blockedDomains.length > 0) {
      parts.push(
        `Excluded/blocklisted domains: DO NOT rely on claims from ${config.blockedDomains.join(', ')}.`
      );
    }
  }

  if (config.enableUrlContext && config.seedUrls.length > 0) {
    parts.push(
      `Deep-read and incorporate exact details from these reference URLs:\n${config.seedUrls
        .slice(0, 20)
        .map((u) => `- ${u}`)
        .join('\n')}`
    );
  }
  if (config.rubricCriteria.length > 0) {
    parts.push(
      `Consistency rubric requirements:\n${config.rubricCriteria
        .map((c, idx) => `${idx + 1}. ${c}`)
        .join('\n')}`
    );
  }

  return parts.join('\n\n');
}

interface ExtractedGrounding {
  executedQueries: string[];
  sources: GroundedSourceItem[];
  claimMappings: ClaimCitationMapping[];
  hasGroundingMetadata: boolean;
}

function extractGroundingFromResponse(
  rawResponse: any,
  config: SearchRunConfig,
  legLabel?: string,
  sourceOffset = 0
): ExtractedGrounding {
  const candidate = rawResponse?.candidates?.[0];
  const gm = candidate?.groundingMetadata;
  const urlCtxMeta = candidate?.urlContextMetadata;

  const executedQueries: string[] = Array.isArray(gm?.webSearchQueries)
    ? gm.webSearchQueries.map(String)
    : [];

  const rawChunks: any[] = Array.isArray(gm?.groundingChunks) ? gm.groundingChunks : [];
  const rawSupports: any[] = Array.isArray(gm?.groundingSupports) ? gm.groundingSupports : [];
  const rawUrlMeta: any[] = Array.isArray(urlCtxMeta?.urlMetadata) ? urlCtxMeta.urlMetadata : [];

  const supportCounts = new Map<number, number>();
  for (const sup of rawSupports) {
    const indices: number[] = Array.isArray(sup?.groundingChunkIndices)
      ? sup.groundingChunkIndices
      : [];
    for (const idx of indices) {
      supportCounts.set(idx, (supportCounts.get(idx) ?? 0) + 1);
    }
  }

  const sources: GroundedSourceItem[] = [];
  const seenUris = new Set<string>();
  rawChunks.forEach((chunk, idx) => {
    const uri = chunk?.web?.uri || chunk?.retrievedContext?.uri || '';
    const title =
      chunk?.web?.title || chunk?.retrievedContext?.title || uri || `Source ${sourceOffset + idx + 1}`;
    if (!uri) return;
    seenUris.add(String(uri));
    const domain = extractDomain(uri, title);
    sources.push({
      index: sourceOffset + idx,
      uri: String(uri),
      title: String(title),
      domain,
      filterStatus: classifyDomainFilter(domain, config.allowedDomains, config.blockedDomains),
      supportCount: supportCounts.get(idx) ?? 0,
      ...(legLabel ? { leg: legLabel } : {}),
    });
  });

  // Also capture successfully retrieved URL Context pages as sources if not already listed
  for (const um of rawUrlMeta) {
    const status = String(um?.urlRetrievalStatus || '');
    const uri = String(um?.retrievedUrl || '');
    if (!uri || seenUris.has(uri)) continue;
    if (status && !status.toUpperCase().includes('SUCCESS')) continue;
    seenUris.add(uri);
    const domain = extractDomain(uri, uri);
    sources.push({
      index: sourceOffset + sources.length,
      uri,
      title: uri,
      domain,
      filterStatus: classifyDomainFilter(domain, config.allowedDomains, config.blockedDomains),
      supportCount: 1,
      ...(legLabel ? { leg: legLabel } : { leg: 'url-context' }),
    });
  }

  const claimMappings: ClaimCitationMapping[] = [];
  rawSupports.forEach((sup, idx) => {
    const claimText = sup?.segment?.text?.trim();
    if (!claimText) return;
    const localIndices: number[] = Array.isArray(sup?.groundingChunkIndices)
      ? sup.groundingChunkIndices
      : [];
    const mappedIndices = localIndices.map((i) => i + sourceOffset);
    const confidenceScores: number[] = Array.isArray(sup?.confidenceScores)
      ? sup.confidenceScores.map(Number)
      : [];
    claimMappings.push({
      index: idx,
      claimText: String(claimText),
      startIndex: Number(sup?.segment?.startIndex ?? 0),
      endIndex: Number(sup?.segment?.endIndex ?? claimText.length),
      sourceIndices: mappedIndices,
      confidenceScores,
      groundingStatus: mappedIndices.length > 0 ? 'grounded' : 'ungrounded',
    });
  });

  const hasGroundingMetadata = Boolean(
    sources.length > 0 || executedQueries.length > 0 || rawSupports.length > 0
  );

  return { executedQueries, sources, claimMappings, hasGroundingMetadata };
}

function estimateTokens(value: unknown): number {
  const str = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return Math.max(1, Math.ceil(str.length / 4));
}

function extractUsageTokens(usage: any): {
  promptTokens: number;
  candidateTokens: number;
  totalTokens: number;
} {
  const promptTokens = Number(usage?.promptTokenCount ?? 0) || 0;
  const candidateTokens = Number(usage?.candidatesTokenCount ?? 0) || 0;
  const totalTokens = Number(usage?.totalTokenCount ?? promptTokens + candidateTokens) || 0;
  return { promptTokens, candidateTokens, totalTokens };
}

function buildCompactEnvelope(params: {
  config: SearchRunConfig;
  configFingerprint: string;
  createdAt: string;
  structuredData: unknown;
  epistemic: EpistemicReport;
  claimMappings: ClaimCitationMapping[];
  sources: GroundedSourceItem[];
  discoveries: DiscoveryReport;
  resolvedCitations: ResolvedCitationRecord[];
  recommendedSearches: RecommendedSearchItem[];
  groundingIntegrity: GroundingIntegrityReport;
  stageMetrics: StageBenchmarkMetric[];
}): CompactLlmEnvelope {
  const {
    config,
    configFingerprint,
    createdAt,
    structuredData,
    epistemic,
    claimMappings,
    sources,
    discoveries,
    resolvedCitations,
    recommendedSearches,
    groundingIntegrity,
    stageMetrics,
  } = params;

  const models = resolveStageModels(config);
  const filteredClaims = config.strictCitations
    ? claimMappings.filter((c) => c.groundingStatus !== 'ungrounded')
    : claimMappings;

  return {
    tool: config.toolName || 'gemini_grounded_search',
    configFingerprint,
    executedAt: createdAt,
    model: config.model,
    modelsUsed: {
      search: config.model === 'deep-research-preview-04-2026' ? config.model : models.searchModel,
      extraction: models.extractionModel,
      auditing: models.auditingModel,
    },
    groundingStatus: groundingIntegrity.status,
    ...(groundingIntegrity.failureReason
      ? { groundingFailureReason: groundingIntegrity.failureReason }
      : {}),
    searchDepth: config.searchDepth,
    strictCitations: config.strictCitations,
    structuredData,
    epistemic,
    verifiedClaims: filteredClaims.slice(0, 30).map((c) => ({
      claim: c.claimText,
      status: c.groundingStatus,
      sources: c.sourceIndices.map((i) => i + 1),
    })),
    sources: sources.map((s) => ({
      id: s.index + 1,
      title: s.title,
      domain: s.domain,
      url: s.uri,
      filterStatus: s.filterStatus,
    })),
    newTerminology: discoveries.terminology.map((t) => ({
      term: t.term,
      definition: t.definition,
    })),
    discoveries,
    resolvedCitations,
    nextToolCalls: recommendedSearches.map((r) => ({
      category: r.category,
      gapAddressed: r.gapAddressed,
      arguments: r.toolPayload,
    })),
    stageMetrics,
  };
}

function emptyDiscoveries(): DiscoveryReport {
  return { terminology: [], concepts: [], references: [] };
}

function defaultSkippedEpistemic(reason: string): EpistemicReport {
  return {
    confidence: 'low',
    confidenceRationale: reason,
    coverageGaps: [],
    conflicts: [],
    dataFreshness: {
      newestDate: 'Not evaluated',
      oldestDate: 'Not evaluated',
      summary: reason,
    },
  };
}

// =========================================================================
// Independent Modular Stage 2 Runners (2A Extraction, 2B Epistemic Audit,
// 2C Terminology Discovery, 2D Follow-Up Query Generation)
// =========================================================================

async function runStructuredExtractionStage(params: {
  config: SearchRunConfig;
  model: AnalysisModelId;
  resolvedPrompt: string;
  groundedAnswerText: string;
  sources: GroundedSourceItem[];
  executedQueriesCount: number;
  extraDirective?: string;
  stageLabel?: string;
}): Promise<{
  structuredOutput: unknown;
  rawApiCall: RawApiCallEnvelope;
  rawApiCalls: RawApiCallEnvelope[];
  metric: StageBenchmarkMetric;
}> {
  const ai = getGeminiClient();
  const startedAt = Date.now();
  const normalizedUserSchema = normalizeToGeminiSchema(params.config.responseSchema);
  const stageLabel = params.stageLabel || 'Stage 2A — Structured Extraction';
  const basePromptParts = [
    'Extract a strictly accurate JSON object conforming to the target schema using ONLY the grounded evidence below.',
    'Do not fabricate facts not present in the grounded evidence. If a required array or citation field lacks grounded evidence, emit an empty array [] or omit the ungrounded item — NEVER emit "Unverified in retrieved sources" or "Unverified..." placeholder strings inside arrays or citation fields.',
    ...(params.extraDirective ? [params.extraDirective] : []),
    `Original search prompt: ${params.resolvedPrompt}`,
    `Grounded evidence:\n${params.groundedAnswerText}`,
    `Sources:\n${params.sources
      .map((s) => `[${s.index + 1}] ${s.title} (${s.domain}) — ${s.uri}`)
      .join('\n')}`,
  ];

  const isMediumExtraction =
    params.config.thinkingLevel === 'MEDIUM' ||
    params.config.toolName === 'discover_legal_terms';
  const stage2aThinkingLevel = isMediumExtraction ? 'MEDIUM' : 'LOW';
  const stage2aThinkingConfig = resolveThinkingConfig(params.model, stage2aThinkingLevel);

  const buildStructRequest = (promptText: string, systemInstruction: string) => ({
    model: params.model,
    contents: promptText,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: normalizedUserSchema,
      maxOutputTokens: 65536,
      ...(stage2aThinkingConfig ? { thinkingConfig: stage2aThinkingConfig } : {}),
      ...(typeof params.config.seed === 'number' ? { seed: params.config.seed } : {}),
    },
  });

  const structRequest = buildStructRequest(
    basePromptParts.join('\n\n'),
    'You are a deterministic structured data extractor. Return strictly valid JSON adhering to the supplied responseSchema.'
  );

  const attempt1Started = Date.now();
  const structResp = isMediumExtraction
    ? await generateContentWithTimeout(ai, structRequest as any, 240_000, 1500, 1)
    : await generateContentWithTimeout(ai, structRequest as any);
  const attempt1DurationMs = Date.now() - attempt1Started;
  const tokens1 = extractUsageTokens(structResp.usageMetadata);
  const rawApiCalls: RawApiCallEnvelope[] = [
    {
      stage: stageLabel,
      model: params.model,
      durationMs: attempt1DurationMs,
      request: structRequest,
      response: JSON.parse(JSON.stringify(structResp)),
      usageMetadata: structResp.usageMetadata
        ? {
            promptTokenCount: tokens1.promptTokens,
            candidatesTokenCount: tokens1.candidateTokens,
            totalTokenCount: tokens1.totalTokens,
          }
        : undefined,
    },
  ];

  let structuredOutput: unknown;
  let totalPromptTokens = tokens1.promptTokens;
  let totalCandidateTokens = tokens1.candidateTokens;
  let totalTokens = tokens1.totalTokens;

  try {
    structuredOutput = JSON.parse((structResp.text ?? '').trim());
  } catch {
    const retryPrompt = [
      'CRITICAL RETRY DIRECTIVE: The previous extraction returned malformed or truncated JSON. Return strictly valid, complete, concise JSON conforming to the responseSchema. Emit zero prose commentary, scratchpad notes, or parenthetical explanations inside array elements.',
      ...basePromptParts,
    ].join('\n\n');
    const retryRequest = buildStructRequest(
      retryPrompt,
      'You are a deterministic structured data extractor. Return strictly valid, complete, concise JSON adhering to the supplied responseSchema with zero prose commentary inside array elements.'
    );
    const attempt2Started = Date.now();
    const retryResp = isMediumExtraction
      ? await generateContentWithTimeout(ai, retryRequest as any, 240_000, 1500, 1)
      : await generateContentWithTimeout(ai, retryRequest as any);
    const attempt2DurationMs = Date.now() - attempt2Started;
    const tokens2 = extractUsageTokens(retryResp.usageMetadata);
    totalPromptTokens += tokens2.promptTokens;
    totalCandidateTokens += tokens2.candidateTokens;
    totalTokens += tokens2.totalTokens;
    rawApiCalls.push({
      stage: `${stageLabel} (JSON Retry)`,
      model: params.model,
      durationMs: attempt2DurationMs,
      request: retryRequest,
      response: JSON.parse(JSON.stringify(retryResp)),
      usageMetadata: retryResp.usageMetadata
        ? {
            promptTokenCount: tokens2.promptTokens,
            candidatesTokenCount: tokens2.candidateTokens,
            totalTokenCount: tokens2.totalTokens,
          }
        : undefined,
    });

    try {
      structuredOutput = JSON.parse((retryResp.text ?? '').trim());
    } catch (retryErr: unknown) {
      const msg = retryErr instanceof Error ? retryErr.message : String(retryErr);
      throw new Error(
        `Stage 2A structured JSON extraction failed closed after retry: invalid JSON response (${msg})`
      );
    }
  }

  const durationMs = Date.now() - startedAt;
  return {
    structuredOutput,
    rawApiCall: rawApiCalls[rawApiCalls.length - 1],
    rawApiCalls,
    metric: {
      stageId: 'stage_2a_extraction',
      stageLabel,
      status: 'completed',
      model: params.model,
      durationMs,
      promptTokens: totalPromptTokens,
      candidateTokens: totalCandidateTokens,
      totalTokens,
      executedQueriesCount: params.executedQueriesCount,
      sourcesRetrievedCount: params.sources.length,
    },
  };
}

async function runEpistemicAuditStage(params: {
  config: SearchRunConfig;
  model: AnalysisModelId;
  resolvedPrompt: string;
  groundedAnswerText: string;
  executedQueries: string[];
  sources: GroundedSourceItem[];
}): Promise<{
  epistemic: EpistemicReport;
  rubricAudit: RubricAuditItem[];
  rawApiCall: RawApiCallEnvelope;
  metric: StageBenchmarkMetric;
}> {
  const ai = getGeminiClient();
  const startedAt = Date.now();
  const auditSchema = {
    type: Type.OBJECT,
    properties: {
      epistemic: {
        type: Type.OBJECT,
        properties: {
          confidence: { type: Type.STRING, enum: ['high', 'medium', 'low'] },
          confidenceRationale: { type: Type.STRING },
          coverageGaps: { type: Type.ARRAY, items: { type: Type.STRING } },
          conflicts: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                topic: { type: Type.STRING },
                sourceA: { type: Type.STRING },
                sourceB: { type: Type.STRING },
                summary: { type: Type.STRING },
              },
              required: ['topic', 'sourceA', 'sourceB', 'summary'],
            },
          },
          dataFreshness: {
            type: Type.OBJECT,
            properties: {
              newestDate: { type: Type.STRING },
              oldestDate: { type: Type.STRING },
              summary: { type: Type.STRING },
            },
            required: ['newestDate', 'oldestDate', 'summary'],
          },
        },
        required: ['confidence', 'confidenceRationale', 'coverageGaps', 'conflicts', 'dataFreshness'],
      },
      rubricAudit: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            criterion: { type: Type.STRING },
            status: { type: Type.STRING, enum: ['pass', 'partial', 'fail'] },
            note: { type: Type.STRING },
          },
          required: ['criterion', 'status', 'note'],
        },
      },
    },
    required: ['epistemic', 'rubricAudit'],
  };

  const auditPrompt = [
    'Audit the grounded search execution below for epistemic reliability and rubric compliance.',
    'Produce:',
    '1) An epistemic assessment: confidence level, explicit coverage gaps (what was NOT verified or missing), any conflicts between sources, and publication freshness window.',
    '2) Rubric compliance audit against each criterion listed below (or empty array if none specified).',
    `Original query: ${params.resolvedPrompt}`,
    `Executed queries: ${JSON.stringify(params.executedQueries)}`,
    `Rubric criteria: ${JSON.stringify(params.config.rubricCriteria)}`,
    `Sources:\n${params.sources
      .map((s) => `[${s.index + 1}] ${s.title} (${s.domain}) — ${s.uri}`)
      .join('\n')}`,
    `Grounded output:\n${params.groundedAnswerText}`,
  ].join('\n\n');

  const auditRequest = {
    model: params.model,
    contents: auditPrompt,
    config: {
      systemInstruction:
        'You are a precision epistemic quality auditor for LLM search tools. Return strictly valid JSON.',
      responseMimeType: 'application/json',
      responseSchema: auditSchema,
      ...(typeof params.config.seed === 'number' ? { seed: params.config.seed } : {}),
    },
  };

  const auditResp = await generateContentWithTimeout(ai, auditRequest as any);
  const durationMs = Date.now() - startedAt;
  const tokens = extractUsageTokens(auditResp.usageMetadata);

  let parsed: any = {};
  try {
    parsed = JSON.parse((auditResp.text ?? '{}').trim());
  } catch {
    parsed = {};
  }

  const epistemic: EpistemicReport = parsed.epistemic ?? {
    confidence: 'medium',
    confidenceRationale: 'Epistemic audit returned partial metadata.',
    coverageGaps: [],
    conflicts: [],
    dataFreshness: {
      newestDate: 'Unknown',
      oldestDate: 'Unknown',
      summary: 'Not specified in sources.',
    },
  };
  const rubricAudit: RubricAuditItem[] = Array.isArray(parsed.rubricAudit)
    ? parsed.rubricAudit
    : [];

  return {
    epistemic,
    rubricAudit,
    rawApiCall: {
      stage: 'Stage 2B — Epistemic & Rubric Auditing',
      model: params.model,
      durationMs,
      request: auditRequest,
      response: JSON.parse(JSON.stringify(auditResp)),
      usageMetadata: auditResp.usageMetadata
        ? {
            promptTokenCount: tokens.promptTokens,
            candidatesTokenCount: tokens.candidateTokens,
            totalTokenCount: tokens.totalTokens,
          }
        : undefined,
    },
    metric: {
      stageId: 'stage_2b_epistemic_audit',
      stageLabel: 'Stage 2B — Epistemic Auditing',
      status: 'completed',
      model: params.model,
      durationMs,
      ...tokens,
      executedQueriesCount: params.executedQueries.length,
      sourcesRetrievedCount: params.sources.length,
    },
  };
}

async function runTerminologyDiscoveryStage(params: {
  config: SearchRunConfig;
  model: AnalysisModelId;
  resolvedPrompt: string;
  groundedAnswerText: string;
  sources: GroundedSourceItem[];
  executedQueriesCount: number;
}): Promise<{
  discoveries: DiscoveryReport;
  rawApiCall: RawApiCallEnvelope;
  metric: StageBenchmarkMetric;
}> {
  const ai = getGeminiClient();
  const startedAt = Date.now();
  const discoverySchema = {
    type: Type.OBJECT,
    properties: {
      terminology: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            term: { type: Type.STRING },
            category: { type: Type.STRING },
            definition: { type: Type.STRING },
            sourceRef: { type: Type.STRING },
          },
          required: ['term', 'category', 'definition', 'sourceRef'],
        },
      },
      concepts: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            name: { type: Type.STRING },
            summary: { type: Type.STRING },
            relevance: { type: Type.STRING },
          },
          required: ['name', 'summary', 'relevance'],
        },
      },
      references: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            identifier: { type: Type.STRING },
            context: { type: Type.STRING },
          },
          required: ['title', 'identifier', 'context'],
        },
      },
    },
    required: ['terminology', 'concepts', 'references'],
  };

  const discoveryPrompt = [
    'Extract newly discovered specialized terminology, doctrinal/technical concepts, and specific external references (statutes, cases, papers, standards, specs, filings) surfaced strictly in the grounded evidence below.',
    `Original query: ${params.resolvedPrompt}`,
    `Sources:\n${params.sources
      .map((s) => `[${s.index + 1}] ${s.title} (${s.domain}) — ${s.uri}`)
      .join('\n')}`,
    `Grounded output:\n${params.groundedAnswerText}`,
  ].join('\n\n');

  const discoveryRequest = {
    model: params.model,
    contents: discoveryPrompt,
    config: {
      systemInstruction:
        'You extract domain terminology, concepts, and primary references strictly from retrieved research outputs. Return valid JSON.',
      responseMimeType: 'application/json',
      responseSchema: discoverySchema,
      ...(typeof params.config.seed === 'number' ? { seed: params.config.seed } : {}),
    },
  };

  const resp = await generateContentWithTimeout(ai, discoveryRequest as any);
  const durationMs = Date.now() - startedAt;
  const tokens = extractUsageTokens(resp.usageMetadata);

  let parsed: any = {};
  try {
    parsed = JSON.parse((resp.text ?? '{}').trim());
  } catch {
    parsed = {};
  }

  const discoveries: DiscoveryReport = {
    terminology: Array.isArray(parsed.terminology) ? parsed.terminology : [],
    concepts: Array.isArray(parsed.concepts) ? parsed.concepts : [],
    references: Array.isArray(parsed.references) ? parsed.references : [],
  };

  return {
    discoveries,
    rawApiCall: {
      stage: 'Stage 2C — Terminology & Reference Discovery',
      model: params.model,
      durationMs,
      request: discoveryRequest,
      response: JSON.parse(JSON.stringify(resp)),
      usageMetadata: resp.usageMetadata
        ? {
            promptTokenCount: tokens.promptTokens,
            candidatesTokenCount: tokens.candidateTokens,
            totalTokenCount: tokens.totalTokens,
          }
        : undefined,
    },
    metric: {
      stageId: 'stage_2c_terminology',
      stageLabel: 'Stage 2C — Terminology Discovery',
      status: 'completed',
      model: params.model,
      durationMs,
      ...tokens,
      executedQueriesCount: params.executedQueriesCount,
      sourcesRetrievedCount: params.sources.length,
    },
  };
}

async function runFollowUpGenerationStage(params: {
  config: SearchRunConfig;
  model: AnalysisModelId;
  resolvedPrompt: string;
  groundedAnswerText: string;
  executedQueries: string[];
  sources: GroundedSourceItem[];
}): Promise<{
  recommendedSearches: RecommendedSearchItem[];
  rawApiCall: RawApiCallEnvelope;
  metric: StageBenchmarkMetric;
}> {
  const ai = getGeminiClient();
  const startedAt = Date.now();
  const followUpSchema = {
    type: Type.OBJECT,
    properties: {
      recommendedSearches: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            query: { type: Type.STRING },
            category: {
              type: Type.STRING,
              enum: ['narrowing', 'broadening', 'adversarial', 'terminology_pivot'],
            },
            rationale: { type: Type.STRING },
            gapAddressed: { type: Type.STRING },
            targetDomains: { type: Type.ARRAY, items: { type: Type.STRING } },
            recommendedDepth: { type: Type.STRING, enum: ['single', 'fanout'] },
            recommendedRecency: { type: Type.STRING, enum: ['any', '24h', '7d', '30d', '1y'] },
          },
          required: [
            'query',
            'category',
            'rationale',
            'gapAddressed',
            'targetDomains',
            'recommendedDepth',
            'recommendedRecency',
          ],
        },
      },
    },
    required: ['recommendedSearches'],
  };

  const followUpPrompt = [
    'Generate 4 to 6 high-leverage, machine-actionable follow-up search queries spanning narrowing, broadening, adversarial/counter-evidence verification, and newly discovered terminology pivots.',
    'Each recommendation must directly target an unverified gap, exception, or primary-source verification need.',
    `Original query: ${params.resolvedPrompt}`,
    `Executed queries: ${JSON.stringify(params.executedQueries)}`,
    `Sources:\n${params.sources
      .map((s) => `[${s.index + 1}] ${s.title} (${s.domain}) — ${s.uri}`)
      .join('\n')}`,
    `Grounded output:\n${params.groundedAnswerText}`,
  ].join('\n\n');

  const followUpRequest = {
    model: params.model,
    contents: followUpPrompt,
    config: {
      systemInstruction:
        'You are a precision search query strategist generating machine-callable follow-up searches. Return strictly valid JSON.',
      responseMimeType: 'application/json',
      responseSchema: followUpSchema,
      ...(typeof params.config.seed === 'number' ? { seed: params.config.seed } : {}),
    },
  };

  const resp = await generateContentWithTimeout(ai, followUpRequest as any);
  const durationMs = Date.now() - startedAt;
  const tokens = extractUsageTokens(resp.usageMetadata);

  let parsed: any = {};
  try {
    parsed = JSON.parse((resp.text ?? '{}').trim());
  } catch {
    parsed = {};
  }

  const recommendedSearches: RecommendedSearchItem[] = (
    Array.isArray(parsed.recommendedSearches) ? parsed.recommendedSearches : []
  ).map((item: any, idx: number) => ({
    id: `rec_${idx}_${crypto.randomBytes(3).toString('hex')}`,
    query: String(item.query || ''),
    category: item.category || 'narrowing',
    rationale: String(item.rationale || ''),
    gapAddressed: String(item.gapAddressed || ''),
    targetDomains: Array.isArray(item.targetDomains) ? item.targetDomains.map(String) : [],
    toolPayload: {
      query: String(item.query || ''),
      depth: item.recommendedDepth === 'fanout' ? 'fanout' : 'single',
      recencyWindow: item.recommendedRecency || params.config.recencyWindow || 'any',
      requiredDomains: Array.isArray(item.targetDomains) ? item.targetDomains.map(String) : [],
    },
  }));

  return {
    recommendedSearches,
    rawApiCall: {
      stage: 'Stage 2D — Follow-Up Query Generation',
      model: params.model,
      durationMs,
      request: followUpRequest,
      response: JSON.parse(JSON.stringify(resp)),
      usageMetadata: resp.usageMetadata
        ? {
            promptTokenCount: tokens.promptTokens,
            candidatesTokenCount: tokens.candidateTokens,
            totalTokenCount: tokens.totalTokens,
          }
        : undefined,
    },
    metric: {
      stageId: 'stage_2d_followups',
      stageLabel: 'Stage 2D — Follow-Up Generation',
      status: 'completed',
      model: params.model,
      durationMs,
      ...tokens,
      executedQueriesCount: params.executedQueries.length,
      sourcesRetrievedCount: params.sources.length,
    },
  };
}

/**
 * Runs enabled Stage 2 post-analysis steps independently in parallel, using the user's
 * independent extractionModel and auditingModel selections and respecting all 4 stage toggles.
 */
export async function runPostAnalysisStage(params: {
  config: SearchRunConfig;
  resolvedPrompt: string;
  groundedAnswerText: string;
  executedQueries: string[];
  sources: GroundedSourceItem[];
  existingStructuredOutput?: unknown;
}): Promise<{
  structuredOutput: unknown;
  epistemic: EpistemicReport;
  rubricAudit: RubricAuditItem[];
  discoveries: DiscoveryReport;
  recommendedSearches: RecommendedSearchItem[];
  rawApiCalls: RawApiCallEnvelope[];
  stageMetrics: StageBenchmarkMetric[];
}> {
  const { extractionModel, auditingModel } = resolveStageModels(params.config);
  const stages = resolveStageToggles(params.config);
  const rawApiCalls: RawApiCallEnvelope[] = [];
  const stageMetrics: StageBenchmarkMetric[] = [];

  // Stage 2A — Structured Extraction
  const pExtraction = (async () => {
    if (params.existingStructuredOutput !== undefined) {
      stageMetrics.push({
        stageId: 'stage_2a_extraction',
        stageLabel: 'Stage 2A — Structured Extraction',
        status: 'skipped',
        model: extractionModel,
        durationMs: 0,
        promptTokens: 0,
        candidateTokens: 0,
        totalTokens: 0,
        executedQueriesCount: params.executedQueries.length,
        sourcesRetrievedCount: params.sources.length,
        skipReason: 'Structured JSON produced natively in Stage 1',
      });
      return { structuredOutput: params.existingStructuredOutput };
    }
    if (!stages.structuredExtraction) {
      stageMetrics.push({
        stageId: 'stage_2a_extraction',
        stageLabel: 'Stage 2A — Structured Extraction',
        status: 'skipped',
        model: extractionModel,
        durationMs: 0,
        promptTokens: 0,
        candidateTokens: 0,
        totalTokens: 0,
        executedQueriesCount: params.executedQueries.length,
        sourcesRetrievedCount: params.sources.length,
        skipReason: 'Disabled by stage toggle',
      });
      return { structuredOutput: null };
    }
    const res = await runStructuredExtractionStage({
      config: params.config,
      model: extractionModel,
      resolvedPrompt: params.resolvedPrompt,
      groundedAnswerText: params.groundedAnswerText,
      sources: params.sources,
      executedQueriesCount: params.executedQueries.length,
    });
    rawApiCalls.push(...res.rawApiCalls);
    stageMetrics.push(res.metric);
    return { structuredOutput: res.structuredOutput };
  })();

  // Stage 2B — Epistemic Auditing
  const pEpistemic = (async () => {
    if (!stages.epistemicAudit) {
      stageMetrics.push({
        stageId: 'stage_2b_epistemic_audit',
        stageLabel: 'Stage 2B — Epistemic Auditing',
        status: 'skipped',
        model: auditingModel,
        durationMs: 0,
        promptTokens: 0,
        candidateTokens: 0,
        totalTokens: 0,
        executedQueriesCount: params.executedQueries.length,
        sourcesRetrievedCount: params.sources.length,
        skipReason: 'Disabled by stage toggle',
      });
      return {
        epistemic: defaultSkippedEpistemic('Epistemic auditing stage disabled by configuration.'),
        rubricAudit: [] as RubricAuditItem[],
      };
    }
    const res = await runEpistemicAuditStage({
      config: params.config,
      model: auditingModel,
      resolvedPrompt: params.resolvedPrompt,
      groundedAnswerText: params.groundedAnswerText,
      executedQueries: params.executedQueries,
      sources: params.sources,
    });
    rawApiCalls.push(res.rawApiCall);
    stageMetrics.push(res.metric);
    return { epistemic: res.epistemic, rubricAudit: res.rubricAudit };
  })();

  // Stage 2C — Terminology & Reference Discovery
  const pTerminology = (async () => {
    if (!stages.terminologyDiscovery) {
      stageMetrics.push({
        stageId: 'stage_2c_terminology',
        stageLabel: 'Stage 2C — Terminology Discovery',
        status: 'skipped',
        model: auditingModel,
        durationMs: 0,
        promptTokens: 0,
        candidateTokens: 0,
        totalTokens: 0,
        executedQueriesCount: params.executedQueries.length,
        sourcesRetrievedCount: params.sources.length,
        skipReason: 'Disabled by stage toggle',
      });
      return { discoveries: emptyDiscoveries() };
    }
    const res = await runTerminologyDiscoveryStage({
      config: params.config,
      model: auditingModel,
      resolvedPrompt: params.resolvedPrompt,
      groundedAnswerText: params.groundedAnswerText,
      sources: params.sources,
      executedQueriesCount: params.executedQueries.length,
    });
    rawApiCalls.push(res.rawApiCall);
    stageMetrics.push(res.metric);
    return { discoveries: res.discoveries };
  })();

  // Stage 2D — Follow-Up Query Generation
  const pFollowUps = (async () => {
    if (!stages.followUpGeneration) {
      stageMetrics.push({
        stageId: 'stage_2d_followups',
        stageLabel: 'Stage 2D — Follow-Up Generation',
        status: 'skipped',
        model: auditingModel,
        durationMs: 0,
        promptTokens: 0,
        candidateTokens: 0,
        totalTokens: 0,
        executedQueriesCount: params.executedQueries.length,
        sourcesRetrievedCount: params.sources.length,
        skipReason: 'Disabled by stage toggle',
      });
      return { recommendedSearches: [] as RecommendedSearchItem[] };
    }
    const res = await runFollowUpGenerationStage({
      config: params.config,
      model: auditingModel,
      resolvedPrompt: params.resolvedPrompt,
      groundedAnswerText: params.groundedAnswerText,
      executedQueries: params.executedQueries,
      sources: params.sources,
    });
    rawApiCalls.push(res.rawApiCall);
    stageMetrics.push(res.metric);
    return { recommendedSearches: res.recommendedSearches };
  })();

  const [extRes, epiRes, termRes, fuRes] = await Promise.all([
    pExtraction,
    pEpistemic,
    pTerminology,
    pFollowUps,
  ]);

  // Keep deterministic stage ordering in metrics & raw calls
  const order: Record<string, number> = {
    stage_2a_extraction: 1,
    stage_2b_epistemic_audit: 2,
    stage_2c_terminology: 3,
    stage_2d_followups: 4,
  };
  stageMetrics.sort((a, b) => (order[a.stageId] ?? 99) - (order[b.stageId] ?? 99));

  return {
    structuredOutput: extRes.structuredOutput,
    epistemic: epiRes.epistemic,
    rubricAudit: epiRes.rubricAudit,
    discoveries: termRes.discoveries,
    recommendedSearches: fuRes.recommendedSearches,
    rawApiCalls,
    stageMetrics,
  };
}

function buildFailFastStage2Metrics(
  config: SearchRunConfig,
  reason: string,
  executedQueriesCount: number,
  sourcesRetrievedCount: number
): StageBenchmarkMetric[] {
  const { extractionModel, auditingModel } = resolveStageModels(config);
  return [
    {
      stageId: 'stage_2a_extraction',
      stageLabel: 'Stage 2A — Structured Extraction',
      status: 'skipped_fail_fast',
      model: extractionModel,
      durationMs: 0,
      promptTokens: 0,
      candidateTokens: 0,
      totalTokens: 0,
      executedQueriesCount,
      sourcesRetrievedCount,
      skipReason: reason,
    },
    {
      stageId: 'stage_2b_epistemic_audit',
      stageLabel: 'Stage 2B — Epistemic Auditing',
      status: 'skipped_fail_fast',
      model: auditingModel,
      durationMs: 0,
      promptTokens: 0,
      candidateTokens: 0,
      totalTokens: 0,
      executedQueriesCount,
      sourcesRetrievedCount,
      skipReason: reason,
    },
    {
      stageId: 'stage_2c_terminology',
      stageLabel: 'Stage 2C — Terminology Discovery',
      status: 'skipped_fail_fast',
      model: auditingModel,
      durationMs: 0,
      promptTokens: 0,
      candidateTokens: 0,
      totalTokens: 0,
      executedQueriesCount,
      sourcesRetrievedCount,
      skipReason: reason,
    },
    {
      stageId: 'stage_2d_followups',
      stageLabel: 'Stage 2D — Follow-Up Generation',
      status: 'skipped_fail_fast',
      model: auditingModel,
      durationMs: 0,
      promptTokens: 0,
      candidateTokens: 0,
      totalTokens: 0,
      executedQueriesCount,
      sourcesRetrievedCount,
      skipReason: reason,
    },
  ];
}

function evaluateGroundingIntegrity(params: {
  config: SearchRunConfig;
  useCustomApiTools: boolean;
  customToolCalls: CustomToolCallTrace[];
  customApiRetrievalFailed: boolean;
  customApiFailureReason?: string;
  sources: GroundedSourceItem[];
  executedQueries: string[];
}): GroundingIntegrityReport {
  const {
    config,
    useCustomApiTools,
    customToolCalls,
    customApiRetrievalFailed,
    customApiFailureReason,
    sources,
    executedQueries,
  } = params;

  const liveCustomCalls = customToolCalls.filter((c) => c.executionMode === 'live');
  const customSucceeded = liveCustomCalls.filter((c) => !c.error && (c.httpStatus ?? 200) < 400).length;
  const customFailed = liveCustomCalls.length - customSucceeded;
  const httpErrors = liveCustomCalls
    .filter((c) => Boolean(c.error))
    .map((c) => ({
      toolName: c.toolName,
      path: `${c.resolvedMethod} ${c.resolvedPath}`,
      ...(c.httpStatus !== undefined ? { httpStatus: c.httpStatus } : {}),
      error: c.error || 'Unknown error',
    }));

  const webGroundingRequested = Boolean(config.enableGoogleSearch || config.enableUrlContext);
  const liveCustomRequested = Boolean(useCustomApiTools && config.customApi?.executionMode === 'live');
  const dryRunCustomRequested = Boolean(useCustomApiTools && config.customApi?.executionMode === 'dry-run');

  // 1. Live Custom API failure triggers fail-fast
  if (liveCustomRequested && customApiRetrievalFailed) {
    return {
      status: 'custom_api_failed',
      groundingRequired: true,
      sourcesRetrieved: sources.length,
      executedQueriesCount: executedQueries.length,
      customApiCallsAttempted: liveCustomCalls.length,
      customApiCallsSucceeded: customSucceeded,
      customApiCallsFailed: customFailed,
      failureReason:
        customApiFailureReason ||
        'Live custom API retrieval failed. Downstream extraction and auditing were halted (fail-fast).',
      ...(httpErrors.length > 0 ? { httpErrors } : {}),
    };
  }

  // 2. Live Custom API enabled (without web grounding) but Gemini emitted zero tool calls
  if (liveCustomRequested && !webGroundingRequested && liveCustomCalls.length === 0) {
    return {
      status: 'custom_api_failed',
      groundingRequired: true,
      sourcesRetrieved: sources.length,
      executedQueriesCount: executedQueries.length,
      customApiCallsAttempted: 0,
      customApiCallsSucceeded: 0,
      customApiCallsFailed: 0,
      failureReason:
        'Live Custom API mode was enabled, but zero API tool calls were executed and no external sources were retrieved. Unsupported model knowledge is withheld.',
    };
  }

  // 3. Web grounding enabled (Google Search / URL Context) but 0 sources returned (and no live custom API hits)
  if (webGroundingRequested && sources.length === 0 && customSucceeded === 0) {
    return {
      status: 'grounding_failed',
      groundingRequired: true,
      sourcesRetrieved: 0,
      executedQueriesCount: executedQueries.length,
      customApiCallsAttempted: liveCustomCalls.length,
      customApiCallsSucceeded: customSucceeded,
      customApiCallsFailed: customFailed,
      failureReason:
        'Grounding was enabled (Google Search / URL Context), but retrieval returned 0 sources and no grounding metadata. Unsupported model knowledge is withheld to preserve grounding integrity.',
    };
  }

  // 4. Dry-run custom API mode
  if (dryRunCustomRequested && !webGroundingRequested) {
    return {
      status: 'dry_run',
      groundingRequired: false,
      sourcesRetrieved: sources.length,
      executedQueriesCount: executedQueries.length,
      customApiCallsAttempted: customToolCalls.length,
      customApiCallsSucceeded: 0,
      customApiCallsFailed: 0,
    };
  }

  // 5. Neither grounding nor custom API enabled
  if (!webGroundingRequested && !useCustomApiTools) {
    return {
      status: 'ungrounded_mode',
      groundingRequired: false,
      sourcesRetrieved: sources.length,
      executedQueriesCount: executedQueries.length,
      customApiCallsAttempted: 0,
      customApiCallsSucceeded: 0,
      customApiCallsFailed: 0,
    };
  }

  return {
    status: 'grounded',
    groundingRequired: true,
    sourcesRetrieved: sources.length,
    executedQueriesCount: executedQueries.length,
    customApiCallsAttempted: liveCustomCalls.length,
    customApiCallsSucceeded: customSucceeded,
    customApiCallsFailed: customFailed,
    ...(httpErrors.length > 0 ? { httpErrors } : {}),
  };
}

export async function executeGroundedSearch(
  rawConfig: SearchRunConfig,
  options?: {
    parentRunId?: string | null;
    titleOverride?: string;
  }
): Promise<SearchRunRecord> {
  const config = mergeSearchRunConfig(rawConfig);

  const ai = getGeminiClient();
  const totalStart = Date.now();
  const runId = `run_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const createdAt = new Date().toISOString();
  const resolvedPrompt = interpolatePrompt(config.prompt, config.variables || {});
  const configFingerprint = computeConfigFingerprint(config);
  const { searchModel: effectiveModel } = resolveStageModels(config);

  const tools: Array<Record<string, unknown>> = [];
  if (config.enableGoogleSearch) tools.push({ googleSearch: {} });
  if (config.enableUrlContext) tools.push({ urlContext: {} });

  const thinkingConfig = resolveThinkingConfig(effectiveModel, config.thinkingLevel);
  const rawApiCalls: RawApiCallEnvelope[] = [];
  const stageMetrics: StageBenchmarkMetric[] = [];

  let groundedAnswerText = '';
  let executedQueries: string[] = [];
  let sources: GroundedSourceItem[] = [];
  let claimMappings: ClaimCitationMapping[] = [];
  let customToolCalls: CustomToolCallTrace[] = [];
  let customApiRetrievalFailed = false;
  let customApiFailureReason: string | undefined;
  let nativeStructuredOutput: unknown = undefined;
  let usageMetadata: SearchRunRecord['usageMetadata'] = undefined;

  const useCustomApiTools = Boolean(
    config.customApi?.enabled &&
      Array.isArray(config.customApi.tools) &&
      config.customApi.tools.length > 0
  );

  if (useCustomApiTools && config.customApi) {
    const stage1Start = Date.now();
    const directivePrompt = buildSearchDirectives(config, resolvedPrompt);
    const customStage = await runCustomApiFunctionCallingStage({
      config,
      effectiveModel,
      directivePrompt,
      customApi: config.customApi,
    });
    const stage1DurationMs = Date.now() - stage1Start;

    rawApiCalls.push(...customStage.rawApiCalls);
    customToolCalls = customStage.customToolCalls;
    customApiRetrievalFailed = customStage.retrievalFailed;
    customApiFailureReason = customStage.failureReason;
    usageMetadata = customStage.usageMetadata;

    const seenQueries = new Set<string>();
    for (const tc of customToolCalls) {
      const formatted = formatCustomToolCallAsQuery(tc);
      if (!seenQueries.has(formatted)) {
        seenQueries.add(formatted);
        executedQueries.push(formatted);
      }
    }

    const uriToIndex = new Map<string, number>();
    for (const respObj of customStage.groundingResponses) {
      const extracted = extractGroundingFromResponse(respObj, config, 'hybrid-tool-loop', 0);
      for (const q of extracted.executedQueries) {
        if (!seenQueries.has(q)) {
          seenQueries.add(q);
          executedQueries.push(q);
        }
      }
      const localToGlobal = new Map<number, number>();
      for (const src of extracted.sources) {
        if (uriToIndex.has(src.uri)) {
          const existingIdx = uriToIndex.get(src.uri)!;
          sources[existingIdx].supportCount += src.supportCount;
          localToGlobal.set(src.index, existingIdx);
        } else {
          const globalIdx = sources.length;
          uriToIndex.set(src.uri, globalIdx);
          sources.push({ ...src, index: globalIdx });
          localToGlobal.set(src.index, globalIdx);
        }
      }
      for (const cm of extracted.claimMappings) {
        const remapped = Array.from(
          new Set(
            cm.sourceIndices
              .map((idx) => localToGlobal.get(idx))
              .filter((v): v is number => v !== undefined)
          )
        );
        claimMappings.push({
          ...cm,
          index: claimMappings.length,
          sourceIndices: remapped,
          groundingStatus: remapped.length > 0 ? 'grounded' : 'ungrounded',
        });
      }
    }

    const toolTraceText = customToolCalls
      .map(
        (tc) =>
          `[Round ${tc.round}] ${tc.toolName} (${tc.executionMode.toUpperCase()} ${tc.resolvedMethod} ${tc.resolvedPath})\nArgs: ${JSON.stringify(tc.args)}\nResponse: ${JSON.stringify(tc.responsePreview).slice(0, 1200)}`
      )
      .join('\n\n');

    groundedAnswerText = [
      customStage.answerText,
      toolTraceText ? `\n\n### Custom API Tool Calls Executed\n${toolTraceText}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const s1Tokens = extractUsageTokens(customStage.usageMetadata);
    stageMetrics.push({
      stageId: 'stage_1_retrieval',
      stageLabel: 'Stage 1 — Custom API & Hybrid Retrieval',
      status: customApiRetrievalFailed ? 'failed' : 'completed',
      model: effectiveModel,
      durationMs: stage1DurationMs,
      ...s1Tokens,
      executedQueriesCount: executedQueries.length,
      sourcesRetrievedCount: sources.length,
      ...(customApiFailureReason ? { error: customApiFailureReason } : {}),
    });
  } else if (config.searchDepth === 'fanout') {
    // Stage 0: Fan-out decomposition uses the selected searchModel (no hidden Hydrogen invocation)
    const planStart = Date.now();
    const strictOps =
      config.strictDomains && config.enableGoogleSearch
        ? buildStrictSiteOperators(config).combined
        : '';
    const strictFanoutInstruction = strictOps
      ? `\n\nHARD DOMAIN FILTER (strictDomains=true): Every leg prompt MUST explicitly preserve these Google Search site: operators: ${strictOps}`
      : '';
    const fanoutPlanRequest = {
      model: effectiveModel,
      contents:
        config.toolName === 'discover_legal_terms'
          ? `Decompose this Australian legal research objective into exactly 4 distinct, non-redundant search prompts for parallel execution:
1) primary_causes_and_elements: primary statutory, common-law, and equitable causes of action, legal elements, and required factual predicates
2) foundational_and_appellate_authorities: High Court of Australia and binding intermediate appellate authorities, plus foundational persuasive authorities
3) secondary_statutes_remedies_and_overlays: secondary statutory overlays, accessorial/involved liability, ancillary variation/voiding orders, pre-judgment court interest, and tax/GST treatment of damages
4) defences_apportionment_and_limitations: equitable bars, common-law and statutory defences, proportionate liability/apportionment, and limitation periods/accrual rules

Objective: ${resolvedPrompt}${strictFanoutInstruction}`
          : `Decompose this search objective into exactly 3 distinct, non-redundant search prompts for parallel execution:
1) primary: direct factual investigation
2) authoritative_docs: official specs, primary reports, benchmarks, or regulatory documents
3) adversarial_check: counter-arguments, limitations, edge cases, or recent updates/corrections

Objective: ${resolvedPrompt}${strictFanoutInstruction}`,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            legs: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  legName: { type: Type.STRING },
                  prompt: { type: Type.STRING },
                },
                required: ['legName', 'prompt'],
              },
            },
          },
          required: ['legs'],
        },
      },
    };

    const planResp = await generateContentWithTimeout(ai, fanoutPlanRequest as any);
    const planDurationMs = Date.now() - planStart;
    const planTokens = extractUsageTokens(planResp.usageMetadata);

    rawApiCalls.push({
      stage: 'Stage 0 — Multi-Query Fan-Out Decomposition',
      model: effectiveModel,
      durationMs: planDurationMs,
      request: fanoutPlanRequest,
      response: JSON.parse(JSON.stringify(planResp)),
      usageMetadata: planResp.usageMetadata
        ? {
            promptTokenCount: planTokens.promptTokens,
            candidatesTokenCount: planTokens.candidateTokens,
            totalTokenCount: planTokens.totalTokens,
          }
        : undefined,
    });

    stageMetrics.push({
      stageId: 'stage_0_fanout_plan',
      stageLabel: 'Stage 0 — Fan-Out Decomposition',
      status: 'completed',
      model: effectiveModel,
      durationMs: planDurationMs,
      ...planTokens,
      executedQueriesCount: 0,
      sourcesRetrievedCount: 0,
    });

    let legs: Array<{ legName: string; prompt: string }> = [];
    const maxLegs = config.toolName === 'discover_legal_terms' ? 4 : 3;
    try {
      const parsed = JSON.parse((planResp.text ?? '{}').trim());
      legs = Array.isArray(parsed.legs) ? parsed.legs.slice(0, maxLegs) : [];
    } catch {
      legs = [];
    }
    if (legs.length === 0) {
      legs = [{ legName: 'primary', prompt: resolvedPrompt }];
    }

    const stage1Start = Date.now();
    const legResults = await Promise.all(
      legs.map(async (leg) => {
        const legStart = Date.now();
        const directivePrompt = buildSearchDirectives(config, leg.prompt);
        const reqPayload: Record<string, unknown> = {
          model: effectiveModel,
          contents: directivePrompt,
          config: {
            ...(config.systemInstruction ? { systemInstruction: config.systemInstruction } : {}),
            ...(tools.length > 0 ? { tools } : {}),
            ...(thinkingConfig ? { thinkingConfig } : {}),
            ...(typeof config.seed === 'number' ? { seed: config.seed } : {}),
          },
        };
        const resp = await generateContentWithTimeout(ai, reqPayload as any);
        return {
          legName: leg.legName,
          durationMs: Date.now() - legStart,
          request: reqPayload,
          response: JSON.parse(JSON.stringify(resp)),
          text: resp.text ?? '',
          usage: resp.usageMetadata,
        };
      })
    );
    const stage1DurationMs = Date.now() - stage1Start;

    const seenQueries = new Set<string>();
    const uriToIndex = new Map<string, number>();
    const combinedSections: string[] = [];
    let promptTokens = 0;
    let candidateTokens = 0;
    let totalTokens = 0;
    let hasUsage = false;

    for (const lr of legResults) {
      const legUsage = extractUsageTokens(lr.usage);
      rawApiCalls.push({
        stage: `Stage 1 (Fan-Out: ${lr.legName})`,
        model: effectiveModel,
        durationMs: lr.durationMs,
        request: lr.request,
        response: lr.response,
        usageMetadata: lr.usage
          ? {
              promptTokenCount: legUsage.promptTokens,
              candidatesTokenCount: legUsage.candidateTokens,
              totalTokenCount: legUsage.totalTokens,
            }
          : undefined,
      });

      combinedSections.push(`### ${lr.legName}\n${lr.text}`);
      const extracted = extractGroundingFromResponse(lr.response, config, lr.legName, 0);

      for (const q of extracted.executedQueries) {
        if (!seenQueries.has(q)) {
          seenQueries.add(q);
          executedQueries.push(q);
        }
      }

      const localToGlobal = new Map<number, number>();
      for (const src of extracted.sources) {
        if (uriToIndex.has(src.uri)) {
          const existingIdx = uriToIndex.get(src.uri)!;
          sources[existingIdx].supportCount += src.supportCount;
          localToGlobal.set(src.index, existingIdx);
        } else {
          const globalIdx = sources.length;
          uriToIndex.set(src.uri, globalIdx);
          sources.push({ ...src, index: globalIdx });
          localToGlobal.set(src.index, globalIdx);
        }
      }

      for (const cm of extracted.claimMappings) {
        const remapped = Array.from(
          new Set(
            cm.sourceIndices
              .map((idx) => localToGlobal.get(idx))
              .filter((v): v is number => v !== undefined)
          )
        );
        claimMappings.push({
          ...cm,
          index: claimMappings.length,
          sourceIndices: remapped,
          groundingStatus: remapped.length > 0 ? 'grounded' : 'ungrounded',
        });
      }

      if (lr.usage) {
        hasUsage = true;
        promptTokens += legUsage.promptTokens;
        candidateTokens += legUsage.candidateTokens;
        totalTokens += legUsage.totalTokens;
      }
    }

    if (hasUsage) {
      usageMetadata = {
        promptTokenCount: promptTokens,
        candidatesTokenCount: candidateTokens,
        totalTokenCount: totalTokens,
      };
    }

    stageMetrics.push({
      stageId: 'stage_1_retrieval',
      stageLabel: 'Stage 1 — 3x Fan-Out Grounded Search',
      status: 'completed',
      model: effectiveModel,
      durationMs: stage1DurationMs,
      promptTokens,
      candidateTokens,
      totalTokens,
      executedQueriesCount: executedQueries.length,
      sourcesRetrievedCount: sources.length,
    });

    groundedAnswerText = combinedSections.join('\n\n');
  } else {
    // Single-query grounded execution (Two-Stage OR Native Single-Call JSON+Search)
    const stage1Start = Date.now();
    const directivePrompt = buildSearchDirectives(config, resolvedPrompt);
    const stage1Config: Record<string, unknown> = {
      ...(config.systemInstruction ? { systemInstruction: config.systemInstruction } : {}),
      ...(tools.length > 0 ? { tools } : {}),
      ...(thinkingConfig ? { thinkingConfig } : {}),
      ...(typeof config.seed === 'number' ? { seed: config.seed } : {}),
    };

    if (config.schemaStrategy === 'native') {
      stage1Config.responseMimeType = 'application/json';
      stage1Config.responseSchema = normalizeToGeminiSchema(config.responseSchema);
    }

    const stage1Request = {
      model: effectiveModel,
      contents: directivePrompt,
      config: stage1Config,
    };

    let stage1Resp = await generateContentWithTimeout(ai, stage1Request as any);
    let stage1DurationMs = Date.now() - stage1Start;
    let serializedResp = JSON.parse(JSON.stringify(stage1Resp));
    let s1Tokens = extractUsageTokens(stage1Resp.usageMetadata);

    rawApiCalls.push({
      stage:
        config.schemaStrategy === 'native'
          ? 'Stage 1 — Native Grounded Search + JSON Schema'
          : 'Stage 1 — Grounded Search & URL Context',
      model: effectiveModel,
      durationMs: stage1DurationMs,
      request: stage1Request,
      response: serializedResp,
      usageMetadata: stage1Resp.usageMetadata
        ? {
            promptTokenCount: s1Tokens.promptTokens,
            candidatesTokenCount: s1Tokens.candidateTokens,
            totalTokenCount: s1Tokens.totalTokens,
          }
        : undefined,
    });

    let extracted = extractGroundingFromResponse(serializedResp, config);

    // Bounded 1x Stage-1 retry if googleSearch was enabled but the model answered with 0 search queries & 0 sources
    if (
      config.enableGoogleSearch &&
      extracted.executedQueries.length === 0 &&
      extracted.sources.length === 0
    ) {
      const retryStart = Date.now();
      const strictOps = config.strictDomains ? buildStrictSiteOperators(config).combined : '';
      const hardDirective = [
        'CRITICAL RETRY REQUIREMENT: Your previous response executed ZERO googleSearch tool calls.',
        'You MUST invoke the googleSearch tool now before generating any answer. Do NOT answer from prompt context or memory alone.',
        strictOps ? `Append these exact domain operators to your googleSearch query: ${strictOps}` : '',
      ]
        .filter(Boolean)
        .join(' ');
      const retryPrompt = stripAuslawLeadsForSearchRetry(directivePrompt);
      const retryRequest = {
        model: effectiveModel,
        contents: `${hardDirective}\n\n${retryPrompt}`,
        config: stage1Config,
      };
      const retryResp = await generateContentWithTimeout(ai, retryRequest as any);
      const retryDurationMs = Date.now() - retryStart;
      const retrySerialized = JSON.parse(JSON.stringify(retryResp));
      const retryTokens = extractUsageTokens(retryResp.usageMetadata);

      rawApiCalls.push({
        stage: 'Stage 1 — Grounded Search Retry (Zero-Query Guard)',
        model: effectiveModel,
        durationMs: retryDurationMs,
        request: retryRequest,
        response: retrySerialized,
        usageMetadata: retryResp.usageMetadata
          ? {
              promptTokenCount: retryTokens.promptTokens,
              candidatesTokenCount: retryTokens.candidateTokens,
              totalTokenCount: retryTokens.totalTokens,
            }
          : undefined,
      });

      const retryExtracted = extractGroundingFromResponse(retrySerialized, config);
      stage1Resp = retryResp;
      stage1DurationMs += retryDurationMs;
      serializedResp = retrySerialized;
      s1Tokens = {
        promptTokens: s1Tokens.promptTokens + retryTokens.promptTokens,
        candidateTokens: s1Tokens.candidateTokens + retryTokens.candidateTokens,
        totalTokens: s1Tokens.totalTokens + retryTokens.totalTokens,
      };
      extracted = retryExtracted;
    }

    groundedAnswerText = stage1Resp.text ?? '';
    usageMetadata = stage1Resp.usageMetadata
      ? {
          promptTokenCount: s1Tokens.promptTokens,
          candidatesTokenCount: s1Tokens.candidateTokens,
          totalTokenCount: s1Tokens.totalTokens,
        }
      : undefined;

    executedQueries = extracted.executedQueries;
    sources = extracted.sources;
    claimMappings = extracted.claimMappings;

    if (config.schemaStrategy === 'native') {
      try {
        nativeStructuredOutput = JSON.parse(groundedAnswerText.trim());
      } catch {
        nativeStructuredOutput = { rawText: groundedAnswerText };
      }
    }

    stageMetrics.push({
      stageId: 'stage_1_retrieval',
      stageLabel:
        config.schemaStrategy === 'native'
          ? 'Stage 1 — Native Grounded Search + JSON'
          : 'Stage 1 — Grounded Search & URL Context',
      status: 'completed',
      model: effectiveModel,
      durationMs: stage1DurationMs,
      ...s1Tokens,
      executedQueriesCount: executedQueries.length,
      sourcesRetrievedCount: sources.length,
    });
  }

  // Enforce hard domain stripping when strictDomains=true BEFORE Grounding Integrity & Stage 2
  let strippedBlockedSourcesCount = 0;
  if (config.strictDomains) {
    const filtered = applyStrictDomainFilter(sources, claimMappings, config);
    sources = filtered.sources;
    claimMappings = filtered.claimMappings;
    strippedBlockedSourcesCount = filtered.strippedBlockedSourcesCount;
    const stage1Metric = stageMetrics.find((m) => m.stageId === 'stage_1_retrieval');
    if (stage1Metric) {
      stage1Metric.sourcesRetrievedCount = sources.length;
    }
  }

  // Evaluate Grounding Integrity & enforce Fail-Fast gate BEFORE invoking Stage 2
  const groundingIntegrity = evaluateGroundingIntegrity({
    config,
    useCustomApiTools,
    customToolCalls,
    customApiRetrievalFailed,
    customApiFailureReason,
    sources,
    executedQueries,
  });
  if (config.strictDomains) {
    groundingIntegrity.strictDomainsApplied = true;
    groundingIntegrity.strippedBlockedSourcesCount = strippedBlockedSourcesCount;
  }

  let structuredOutput: unknown = null;
  let epistemic: EpistemicReport;
  let rubricAudit: RubricAuditItem[] = [];
  let discoveries: DiscoveryReport = emptyDiscoveries();
  let recommendedSearches: RecommendedSearchItem[] = [];

  if (
    groundingIntegrity.status === 'grounding_failed' ||
    groundingIntegrity.status === 'custom_api_failed'
  ) {
    // Update Stage 1 metric to failed so benchmark telemetry reflects retrieval failure
    const stage1Metric = stageMetrics.find((m) => m.stageId === 'stage_1_retrieval');
    if (stage1Metric) {
      stage1Metric.status = 'failed';
      stage1Metric.error = groundingIntegrity.failureReason;
    }

    const reason =
      groundingIntegrity.failureReason ||
      'Grounding/retrieval failed; downstream models were not invoked.';

    // Never present unsupported model parametric knowledge as grounded research
    groundedAnswerText = `[${groundingIntegrity.status.toUpperCase()}] ${reason}`;
    structuredOutput = null;
    claimMappings = [];
    epistemic = {
      confidence: 'low',
      confidenceRationale: reason,
      coverageGaps: [reason],
      conflicts: [],
      dataFreshness: {
        newestDate: 'None',
        oldestDate: 'None',
        summary: 'No verified grounded sources retrieved.',
      },
    };
    rubricAudit = [];
    discoveries = emptyDiscoveries();
    recommendedSearches = [];
    stageMetrics.push(
      ...buildFailFastStage2Metrics(config, reason, executedQueries.length, sources.length)
    );
  } else {
    const analysis = await runPostAnalysisStage({
      config,
      resolvedPrompt,
      groundedAnswerText,
      executedQueries,
      sources,
      existingStructuredOutput: nativeStructuredOutput,
    });

    rawApiCalls.push(...analysis.rawApiCalls);
    stageMetrics.push(...analysis.stageMetrics);
    structuredOutput = analysis.structuredOutput;
    epistemic = analysis.epistemic;
    rubricAudit = analysis.rubricAudit;
    discoveries = analysis.discoveries;
    recommendedSearches = analysis.recommendedSearches;
  }

  // Aggregate total token consumption across all executed stages
  const totalPromptTokens = stageMetrics.reduce((acc, m) => acc + m.promptTokens, 0);
  const totalCandidateTokens = stageMetrics.reduce((acc, m) => acc + m.candidateTokens, 0);
  const totalCombinedTokens = stageMetrics.reduce((acc, m) => acc + m.totalTokens, 0);
  if (totalCombinedTokens > 0) {
    usageMetadata = {
      promptTokenCount: totalPromptTokens,
      candidatesTokenCount: totalCandidateTokens,
      totalTokenCount: totalCombinedTokens,
    };
  }

  const resolvedCitations = resolveCitationsServerSide({
    groundedAnswerText,
    structuredOutput,
    claimMappings,
    sources,
    discoveries,
  });

  const llmEnvelope = buildCompactEnvelope({
    config,
    configFingerprint,
    createdAt,
    structuredData: structuredOutput,
    epistemic,
    claimMappings,
    sources,
    discoveries,
    recommendedSearches,
    groundingIntegrity,
    stageMetrics,
    resolvedCitations,
  });

  const compactLlmTokens = estimateTokens(llmEnvelope);
  const fullDebugTokens = estimateTokens(rawApiCalls);
  const savedPercent =
    fullDebugTokens > 0
      ? Math.max(0, Math.round(((fullDebugTokens - compactLlmTokens) / fullDebugTokens) * 100))
      : 0;

  return {
    id: runId,
    parentRunId: options?.parentRunId ?? null,
    title: options?.titleOverride || resolvedPrompt.slice(0, 72) || 'Untitled Search Run',
    createdAt,
    durationMs: Date.now() - totalStart,
    configFingerprint,
    config,
    resolvedPrompt,
    groundedAnswerText,
    structuredOutput,
    executedQueries,
    sources,
    claimMappings,
    epistemic,
    rubricAudit,
    discoveries,
    recommendedSearches,
    groundingIntegrity,
    stageMetrics,
    resolvedCitations,
    llmEnvelope,
    tokenEstimates: {
      compactLlmTokens,
      fullDebugTokens,
      savedPercent,
    },
    rawApiCalls,
    ...(customToolCalls.length > 0 ? { customToolCalls } : {}),
    usageMetadata,
  };
}

export async function runStageBenchmark(rawConfig: Partial<SearchRunConfig>) {
  const config = mergeSearchRunConfig(rawConfig);
  const run = await executeGroundedSearch(config, {
    titleOverride: `[Benchmark] ${config.model}: ${interpolatePrompt(
      config.prompt,
      config.variables || {}
    ).slice(0, 52)}`,
  });
  const modelsUsed = resolveStageModels(config);
  const stages = run.stageMetrics || [];

  return {
    runId: run.id,
    configFingerprint: run.configFingerprint,
    executedAt: run.createdAt,
    totalDurationMs: run.durationMs,
    modelsUsed,
    groundingIntegrity: run.groundingIntegrity,
    totals: {
      promptTokens: stages.reduce((acc, s) => acc + s.promptTokens, 0),
      candidateTokens: stages.reduce((acc, s) => acc + s.candidateTokens, 0),
      totalTokens: stages.reduce((acc, s) => acc + s.totalTokens, 0),
      executedQueriesCount: run.executedQueries.length,
      sourcesRetrievedCount: run.sources.length,
    },
    executedQueries: run.executedQueries,
    sources: run.sources.map((s) => ({
      index: s.index + 1,
      title: s.title,
      domain: s.domain,
      uri: s.uri,
      filterStatus: s.filterStatus,
    })),
    stages,
    tokenEstimates: run.tokenEstimates,
    run,
  };
}

export async function verifyClaimWithUrlContext(params: {
  url: string;
  claimText: string;
  contextQuery: string;
  model?: AnalysisModelId;
}): Promise<UrlVerificationResult> {
  const ai = getGeminiClient();
  const checkedAt = new Date().toISOString();
  const effectiveModel: AnalysisModelId = params.model || 'gemini-4-hydrogen';

  const request = {
    model: effectiveModel,
    contents: `Read the page at ${params.url} using URL Context and verify the following claim against the actual page content.

Claim to verify: "${params.claimText}"
Research context: "${params.contextQuery}"

Respond in concise plain text structured as:
STATUS: SUPPORTED | PARTIALLY_SUPPORTED | UNVERIFIED
VERDICT: One crisp sentence explaining whether the URL supports the claim.
EXCERPT: A short direct quote or factual paraphrase from the page (or "Not found on page").`,
    config: {
      tools: [{ urlContext: {} }],
    },
  };

  const response = await generateContentWithTimeout(ai, request as any);
  const text = (response.text ?? '').trim();

  let status: UrlVerificationResult['status'] = 'unverified';
  if (/STATUS:\s*PARTIALLY_SUPPORTED/i.test(text)) {
    status = 'partially_supported';
  } else if (/STATUS:\s*SUPPORTED/i.test(text)) {
    status = 'supported';
  }

  const verdictMatch = text.match(/VERDICT:\s*([\s\S]*?)(?:\nEXCERPT:|$)/i);
  const excerptMatch = text.match(/EXCERPT:\s*([\s\S]*)$/i);

  return {
    status,
    verdict: verdictMatch?.[1]?.trim() || text.slice(0, 220),
    excerpt: excerptMatch?.[1]?.trim() || 'No direct excerpt returned.',
    checkedAt,
    rawRequest: request,
    rawResponse: JSON.parse(JSON.stringify(response)),
  };
}

export async function buildRunFromDeepResearch(params: {
  interaction: any;
  config: SearchRunConfig;
  resolvedPrompt: string;
  durationMs: number;
  requestPayload: unknown;
}): Promise<SearchRunRecord> {
  const { interaction, resolvedPrompt, durationMs, requestPayload } = params;
  const config = mergeSearchRunConfig(params.config);
  const runId = `dr_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const createdAt = new Date().toISOString();
  const configFingerprint = computeConfigFingerprint(config);

  let fullOutput = '';
  const executedQueries: string[] = [];
  let sources: GroundedSourceItem[] = [];
  const seenUrls = new Set<string>();
  const deepResearchSteps: Array<{ index: number; type: string; summary: string }> = [];

  const steps: any[] = Array.isArray(interaction?.steps) ? interaction.steps : [];
  steps.forEach((step, idx) => {
    if (step.type === 'model_output') {
      const texts = (Array.isArray(step.content) ? step.content : [])
        .filter((c: any) => c.type === 'text' && c.text)
        .map((c: any) => c.text);
      const joined = texts.join('\n');
      if (joined) {
        fullOutput += (fullOutput ? '\n\n' : '') + joined;
        deepResearchSteps.push({ index: idx, type: 'model_output', summary: joined.slice(0, 180) });
      }
    } else if (step.type === 'thought') {
      const summary = Array.isArray(step.summary)
        ? step.summary.map((c: any) => c.text || '').join('')
        : '';
      if (summary) {
        deepResearchSteps.push({ index: idx, type: 'thought', summary: summary.slice(0, 220) });
      }
    } else if (step.type === 'google_search_call') {
      const q =
        step?.arguments?.query ||
        step?.arguments?.queries?.join(', ') ||
        JSON.stringify(step?.arguments || '');
      if (q) {
        executedQueries.push(String(q));
        deepResearchSteps.push({ index: idx, type: 'google_search_call', summary: String(q) });
      }
    } else if (step.type === 'google_search_result') {
      const results = Array.isArray(step.result) ? step.result : [];
      for (const r of results) {
        const uri = r?.url || r?.uri || '';
        if (uri && !seenUrls.has(uri)) {
          seenUrls.add(uri);
          const domain = extractDomain(uri, r?.title);
          sources.push({
            index: sources.length,
            uri,
            title: r?.title || uri,
            domain,
            filterStatus: classifyDomainFilter(domain, config.allowedDomains, config.blockedDomains),
            supportCount: 1,
            leg: 'deep-research',
          });
        }
      }
    } else if (step.type === 'url_context_call') {
      const u = step?.arguments?.url || JSON.stringify(step?.arguments || '');
      deepResearchSteps.push({ index: idx, type: 'url_context_call', summary: String(u) });
    }
  });

  const mdLinkRegex = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = mdLinkRegex.exec(fullOutput)) !== null) {
    const [, title, uri] = match;
    if (!seenUrls.has(uri)) {
      seenUrls.add(uri);
      const domain = extractDomain(uri, title);
      sources.push({
        index: sources.length,
        uri,
        title,
        domain,
        filterStatus: classifyDomainFilter(domain, config.allowedDomains, config.blockedDomains),
        supportCount: 1,
        leg: 'deep-research',
      });
    }
  }

  let strippedBlockedSourcesCount = 0;
  if (config.strictDomains) {
    const filtered = applyStrictDomainFilter(sources, [], config);
    sources = filtered.sources;
    strippedBlockedSourcesCount = filtered.strippedBlockedSourcesCount;
  }

  const groundingIntegrity = evaluateGroundingIntegrity({
    config,
    useCustomApiTools: false,
    customToolCalls: [],
    customApiRetrievalFailed: false,
    sources,
    executedQueries,
  });
  if (config.strictDomains) {
    groundingIntegrity.strictDomainsApplied = true;
    groundingIntegrity.strippedBlockedSourcesCount = strippedBlockedSourcesCount;
  }

  const stageMetrics: StageBenchmarkMetric[] = [
    {
      stageId: 'stage_1_retrieval',
      stageLabel: 'Stage 1 — Deep Research Agent',
      status: groundingIntegrity.status === 'grounding_failed' ? 'failed' : 'completed',
      model: 'deep-research-preview-04-2026',
      durationMs,
      promptTokens: 0,
      candidateTokens: 0,
      totalTokens: 0,
      executedQueriesCount: executedQueries.length,
      sourcesRetrievedCount: sources.length,
      ...(groundingIntegrity.failureReason ? { error: groundingIntegrity.failureReason } : {}),
    },
  ];

  const rawApiCalls: RawApiCallEnvelope[] = [
    {
      stage: 'Deep Research Agent Interaction',
      model: 'deep-research-preview-04-2026',
      durationMs,
      request: requestPayload,
      response: JSON.parse(JSON.stringify(interaction)),
    },
  ];

  let structuredOutput: unknown = null;
  let epistemic: EpistemicReport;
  let rubricAudit: RubricAuditItem[] = [];
  let discoveries: DiscoveryReport = emptyDiscoveries();
  let recommendedSearches: RecommendedSearchItem[] = [];
  let claimMappings: ClaimCitationMapping[] = [];

  if (groundingIntegrity.status === 'grounding_failed') {
    const reason =
      groundingIntegrity.failureReason || 'Deep Research returned 0 grounded sources.';
    fullOutput = `[GROUNDING_FAILED] ${reason}`;
    epistemic = {
      confidence: 'low',
      confidenceRationale: reason,
      coverageGaps: [reason],
      conflicts: [],
      dataFreshness: { newestDate: 'None', oldestDate: 'None', summary: 'No sources retrieved.' },
    };
    stageMetrics.push(
      ...buildFailFastStage2Metrics(config, reason, executedQueries.length, sources.length)
    );
  } else {
    const analysis = await runPostAnalysisStage({
      config,
      resolvedPrompt,
      groundedAnswerText: fullOutput || 'No text output returned.',
      executedQueries,
      sources,
    });
    rawApiCalls.push(...analysis.rawApiCalls);
    stageMetrics.push(...analysis.stageMetrics);
    structuredOutput = analysis.structuredOutput;
    epistemic = analysis.epistemic;
    rubricAudit = analysis.rubricAudit;
    discoveries = analysis.discoveries;
    recommendedSearches = analysis.recommendedSearches;

    const paragraphs = fullOutput
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter((p) => p.length > 35 && !p.startsWith('#'))
      .slice(0, 18);

    claimMappings = paragraphs.map((p, idx) => {
      const linkedIndices: number[] = [];
      sources.forEach((src) => {
        if (p.includes(src.uri) || p.includes(src.domain)) {
          linkedIndices.push(src.index);
        }
      });
      return {
        index: idx,
        claimText: p.slice(0, 320),
        startIndex: 0,
        endIndex: p.length,
        sourceIndices: linkedIndices,
        confidenceScores: [],
        groundingStatus: linkedIndices.length > 0 ? 'grounded' : 'ungrounded',
      };
    });
  }

  const resolvedCitations = resolveCitationsServerSide({
    groundedAnswerText: fullOutput,
    structuredOutput,
    claimMappings,
    sources,
    discoveries,
  });

  const llmEnvelope = buildCompactEnvelope({
    config,
    configFingerprint,
    createdAt,
    structuredData: structuredOutput,
    epistemic,
    claimMappings,
    sources,
    discoveries,
    recommendedSearches,
    groundingIntegrity,
    stageMetrics,
    resolvedCitations,
  });

  const compactLlmTokens = estimateTokens(llmEnvelope);
  const fullDebugTokens = estimateTokens(rawApiCalls);
  const savedPercent =
    fullDebugTokens > 0
      ? Math.max(0, Math.round(((fullDebugTokens - compactLlmTokens) / fullDebugTokens) * 100))
      : 0;

  return {
    id: runId,
    parentRunId: null,
    title: resolvedPrompt.slice(0, 72) || 'Deep Research Run',
    createdAt,
    durationMs,
    configFingerprint,
    config,
    resolvedPrompt,
    groundedAnswerText: fullOutput,
    structuredOutput,
    executedQueries,
    sources,
    claimMappings,
    epistemic,
    rubricAudit,
    discoveries,
    recommendedSearches,
    groundingIntegrity,
    stageMetrics,
    resolvedCitations,
    llmEnvelope,
    tokenEstimates: {
      compactLlmTokens,
      fullDebugTokens,
      savedPercent,
    },
    rawApiCalls,
    deepResearchSteps,
  };
}

// =========================================================================
// Stage-1 Legal Discovery Preset (POST /api/discover/legal)
// =========================================================================

const LEGAL_DISCOVERY_DEFAULT_BLOCKED_DOMAINS = [
  'austlii.edu.au',
  'reddit.com',
  'quora.com',
  'wikipedia.org',
];

export const LEGAL_ELEMENT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    elementKey: {
      type: 'string',
      description: 'Stage-3 ELM-### compatible element identifier (e.g. "ELM-001").',
    },
    label: { type: 'string', description: 'Short element title.' },
    legalTest: { type: 'string', description: 'Exact Australian legal test for this element.' },
    burdenOfProof: {
      type: 'string',
      enum: ['plaintiff', 'defendant', 'shifting'],
    },
    standardOfProof: {
      type: 'string',
      enum: ['balance_of_probabilities', 'briginshaw_s140_2'],
      description:
        'Use "briginshaw_s140_2" for fraud, deceit, dishonesty, or serious misconduct allegations engaging s 140(2) of the uniform Evidence Acts or Briginshaw.',
    },
    requiredFactualPredicate: {
      type: 'string',
      description: 'Factual predicate that Stage-2 EVT-### events must establish.',
    },
    verifiedAuthorities: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          caseName: { type: 'string' },
          citation: { type: 'string' },
          courtLevel: { type: 'string' },
          pinpointParagraph: { type: 'string' },
        },
        required: ['caseName', 'citation'],
      },
    },
    causationAndRemotenessTest: {
      type: 'string',
      description: 'Applicable Australian causation, scope of liability, and remoteness test for this element or claim.',
    },
    concurrentOrAlternativeTo: { type: 'array', items: { type: 'string' } },
    candidateElementId: {
      type: 'string',
      description: 'Optional upstream candidate element identifier for tracking without silent drops.',
    },
    candidateDisposition: {
      type: 'string',
      description: 'Optional disposition of an upstream candidate element (e.g. retained, merged, rejected).',
    },
  },
  required: [
    'elementKey',
    'label',
    'legalTest',
    'burdenOfProof',
    'standardOfProof',
    'requiredFactualPredicate',
    'verifiedAuthorities',
    'causationAndRemotenessTest',
  ],
};

export const LEGAL_DISCOVERY_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    legalTerms: {
      type: 'array',
      items: { type: 'string' },
      description: 'Core legal terms of art, statutory phrases, common-law and equitable doctrines.',
    },
    searchPhrases: {
      type: 'array',
      items: { type: 'string' },
      description: 'Exact quoted search phrases suitable for JADE/AustLII/legislation/AusLaw indexes.',
    },
    searchCombinations: {
      type: 'array',
      items: { type: 'string' },
      description: 'Boolean or multi-term search query combinations (AND/OR/phrase strings).',
    },
    alternativeTerminology: {
      type: 'array',
      items: { type: 'string' },
      description: 'Synonyms, historical common-law/equity phrases, or state-variant terms.',
    },
    jurisdictions: {
      type: 'array',
      items: { type: 'string' },
      description: 'Relevant Australian jurisdictions (cth, nsw, vic, qld, wa, sa, tas, act, nt).',
    },
    legislation: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          act: { type: 'string', description: 'Exact statutory title and year (AGLC4).' },
          sections: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Bare statutory section, schedule, part, or rule identifiers ONLY (e.g. "s 18", "Schedule 2", "s 9-5", "Part VIA"). Emit zero parenthetical commentary or chain-of-thought prose.',
          },
        },
        required: ['act', 'sections'],
      },
      description: 'Applicable statutes and specific sections identified in grounded sources.',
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
        required: ['currentAct', 'currentSections', 'predecessorAct', 'predecessorSections', 'relationship'],
      },
      description: 'Predecessor Acts/sections and uniform state equivalents (may be empty for pure common-law/equity claims).',
    },
    doctrines: {
      type: 'array',
      items: { type: 'string' },
      description: 'Legal doctrines, common-law actions, equitable principles, tests, and elements.',
    },
    defencesAndExceptions: {
      type: 'array',
      items: { type: 'string' },
      description: 'Statutory defences, common-law defences, equitable bars, safe harbours, and exceptions.',
    },
    limitationPeriods: {
      type: 'array',
      items: { type: 'string' },
      description: 'Concise jurisdiction-specific limitation periods and equitable laches/analogy summaries.',
    },
    excludeTerms: {
      type: 'array',
      items: { type: 'string' },
      description: 'Noise terms, unrelated homonym doctrines, or foreign jurisdictions to exclude in Stage-2 queries.',
    },
    leadingAuthorities: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          caseName: { type: 'string' },
          neutralCitation: {
            type: 'string',
            description: 'Neutral or reported AGLC4 citation (e.g. "[2007] HCA 22" or "(1985) 160 CLR 583").',
          },
          courtLevel: { type: 'string' },
          bindingStatus: {
            type: 'string',
            enum: ['binding', 'persuasive', 'overruled', 'unknown'],
          },
        },
        required: ['caseName', 'neutralCitation', 'courtLevel', 'bindingStatus'],
      },
      description: 'Leading judicial authorities strictly grounded in retrieved sources. NEVER include fabricated or unverified cases.',
    },
    causesOfAction: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Short stable ID (e.g. "COA-001").' },
          name: { type: 'string' },
          category: { type: 'string', enum: ['statutory', 'common_law', 'contract', 'tort', 'restitution'] },
          jurisdiction: { type: 'string' },
          elements: { type: 'array', items: LEGAL_ELEMENT_SCHEMA },
          causationAndRemotenessTest: { type: 'string' },
          concurrentOrAlternativeTo: { type: 'array', items: { type: 'string' } },
        },
        required: ['id', 'name', 'category', 'jurisdiction', 'elements'],
      },
      description: 'Statutory and non-statutory causes of action structured with ELM-### elements, burden/standard of proof, and verified authorities.',
    },
    equitableInterests: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Short stable ID (e.g. "EQI-001").' },
          name: { type: 'string' },
          interestType: { type: 'string', enum: ['personal', 'proprietary', 'hybrid'] },
          elements: { type: 'array', items: LEGAL_ELEMENT_SCHEMA },
          thresholdRequirements: { type: 'array', items: { type: 'string' } },
          priorityAndNoticeRules: { type: 'string' },
        },
        required: ['id', 'name', 'interestType', 'elements', 'thresholdRequirements'],
      },
      description: 'Equitable doctrines and interests including equitable rescission ab initio (with restitutio in integrum and pecuniary adjustments), equitable estoppel, fiduciary duties and accessorial claims, unconscionable dealing, and constructive/resulting trusts or equitable liens.',
    },
    precedentLineage: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          authority: { type: 'string' },
          citation: { type: 'string' },
          court: { type: 'string' },
          year: { type: 'string' },
          role: {
            type: 'string',
            enum: ['foundational', 'high_court_reception', 'binding_intermediate', 'statutory_modification'],
          },
          proposition: { type: 'string' },
          pinpointParagraph: { type: 'string' },
        },
        required: ['authority', 'citation', 'court', 'role', 'proposition'],
      },
      description: 'Doctrinal precedent lineage from foundational common-law/equity cases through High Court reception and binding intermediate appellate authority.',
    },
    jurisdictionalDivergences: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          topic: { type: 'string' },
          australianPosition: { type: 'string' },
          divergentJurisdiction: { type: 'string' },
          divergentPosition: { type: 'string' },
          leadingAustralianAuthority: { type: 'string' },
          practicalImpact: { type: 'string' },
        },
        required: [
          'topic',
          'australianPosition',
          'divergentJurisdiction',
          'divergentPosition',
          'leadingAustralianAuthority',
          'practicalImpact',
        ],
      },
      description:
        'Explicit divergences between Australian law and UK/overseas law or between Australian Commonwealth, State, and Territory jurisdictions where raised by the matter facts.',
    },
    equitableBarsAndDefences: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          category: { type: 'string', enum: ['equitable_bar', 'common_law_defence', 'statutory_defence'] },
          appliesTo: { type: 'array', items: { type: 'string' } },
          elementsOrTest: { type: 'string' },
          burdenOfProof: { type: 'string', enum: ['plaintiff', 'defendant', 'shifting'] },
          keyAuthorities: { type: 'array', items: { type: 'string' } },
        },
        required: ['name', 'category', 'appliesTo', 'elementsOrTest', 'burdenOfProof', 'keyAuthorities'],
      },
      description: 'Equitable bars (laches, acquiescence, unclean hands, BFPFVWN, hardship), common-law defences (change of position, contributory negligence, illegality), and statutory defences.',
    },
    remediesAndPriorities: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          remedy: { type: 'string' },
          nature: { type: 'string', enum: ['personal', 'proprietary', 'declaratory', 'hybrid'] },
          electionRequired: { type: 'boolean' },
          doubleRecoveryBar: { type: 'string' },
          priorityAndThirdPartyRules: { type: 'string' },
          statuteOrEquityBasis: { type: 'string' },
          quantifiedLedgerApplication: { type: 'string' },
        },
        required: ['remedy', 'nature', 'statuteOrEquityBasis'],
      },
      description: 'Available remedies (personal vs proprietary), election rules (equitable compensation vs account of profits), double-recovery bars, and Torrens/PPSA priority rules.',
    },
    statutoryOverlays: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          act: { type: 'string' },
          jurisdiction: { type: 'string' },
          sections: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Bare statutory section, schedule, part, or rule identifiers ONLY (e.g. "s 18", "Schedule 2", "s 9-5", "Part VIA"). Emit zero parenthetical commentary or chain-of-thought prose.',
          },
          effectOnNonStatutoryClaim: { type: 'string' },
        },
        required: ['act', 'jurisdiction', 'sections', 'effectOnNonStatutoryClaim'],
      },
      description: 'Statutes modifying, displacing, or overlaying common-law and equitable claims (e.g. Civil Liability Acts, Wrongs Acts, Real Property/Torrens Acts, PPSA, ACL, Evidence Act s 140(2)).',
    },
    limitationPeriodDetails: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          jurisdiction: { type: 'string' },
          claimOrDoctrine: { type: 'string' },
          period: { type: 'string' },
          statuteOrEquitableRule: { type: 'string' },
          triggerEvent: { type: 'string' },
          fraudOrConcealmentPostponement: { type: 'string' },
          equitableLachesAnalogy: { type: 'string' },
        },
        required: ['jurisdiction', 'claimOrDoctrine', 'period', 'statuteOrEquitableRule', 'triggerEvent'],
      },
      description: 'Structured jurisdiction-specific limitation periods, equitable laches/analogy rules, accrual triggers, and fraud/concealment postponement.',
    },
    factuallyRelevantQueries: {
      type: 'array',
      items: { type: 'string' },
      description: 'Fact-pattern-specific search queries bridging the user facts to legal authorities.',
    },
    commentary: {
      type: 'array',
      items: { type: 'string' },
      description: 'Key doctrinal notes, statutory nuances, practitioner commentary, or judicial trends.',
    },
    coverageGaps: {
      type: 'array',
      items: { type: 'string' },
      description: 'Missing primary authorities, non-existent/unverifiable citations, or unresolved jurisdictional questions.',
    },
  },
  required: [
    'legalTerms',
    'searchPhrases',
    'searchCombinations',
    'alternativeTerminology',
    'jurisdictions',
    'legislation',
    'statutoryLineage',
    'doctrines',
    'defencesAndExceptions',
    'limitationPeriods',
    'excludeTerms',
    'leadingAuthorities',
    'causesOfAction',
    'equitableInterests',
    'precedentLineage',
    'jurisdictionalDivergences',
    'equitableBarsAndDefences',
    'remediesAndPriorities',
    'statutoryOverlays',
    'limitationPeriodDetails',
    'factuallyRelevantQueries',
    'commentary',
    'coverageGaps',
  ],
};

function isUnverifiedPlaceholder(value: string): boolean {
  const s = value.trim();
  return !s || /^unverified\b/i.test(s) || /unverified in retrieved sources/i.test(s);
}

function cleanNonPlaceholderString(value: unknown): string {
  const s = String(value ?? '').trim();
  return isUnverifiedPlaceholder(s) ? '' : s;
}

const STATUTORY_PINPOINT_REGEX =
  /^(?:(?:Schedule|Sch\.?|Part|Pt\.?|Division|Div\.?|Subdivision|Subdiv\.?|Chapter|Ch\.?)\s*[A-Za-z0-9.-]+(?:\s*,?\s*)?)?(?:(?:ss?|sections?|regs?|regulations?|cls?|clauses?|rules?|r)\.?\s*)?\d+[A-Za-z0-9.-]*(?:\([A-Za-z0-9]+\))*$/i;

const STATUTORY_CONTAINER_REGEX =
  /^(?:Schedule|Sch\.?|Part|Pt\.?|Division|Div\.?|Subdivision|Subdiv\.?|Chapter|Ch\.?)\s+[A-Za-z0-9.-]+$/i;

export const CITATION_EXTRACTION_EXCLUDED_KEYS = new Set([
  'coverageGaps',
  'quarantinedCitations',
  'commentary',
]);

export function collectCitationEligibleStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed) out.push(trimmed);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectCitationEligibleStrings(item, out);
    }
    return out;
  }
  if (value && typeof value === 'object') {
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (CITATION_EXTRACTION_EXCLUDED_KEYS.has(key)) continue;
      collectCitationEligibleStrings(val, out);
    }
  }
  return out;
}

export function isValidPreRetrievalLead(lead: { title?: string; url?: string }): boolean {
  const title = String(lead.title ?? '').trim();
  const url = String(lead.url ?? '').trim();
  if (!url) return false;
  if (/\bsynthetic\b/i.test(title)) return false;
  if (/jade\.io\/article\//i.test(url) && !/jade\.io\/article\/\d+(?:$|[/?#])/i.test(url)) {
    return false;
  }
  return true;
}

export function sanitizeStatutorySectionTokens(rawSections: unknown): string[] {
  if (!Array.isArray(rawSections)) return [];
  const seen = new Set<string>();
  const out: string[] = [];

  for (const item of rawSections) {
    const cleaned = cleanNonPlaceholderString(item);
    if (!cleaned) continue;

    // Strip trailing parenthetical commentary while preserving attached valid subsection parens like (1)(a)
    const token = cleaned.replace(
      /\s+\((?![0-9]{1,3}[A-Za-z]?\)|[a-z]{1,2}\)|[ivx]{1,4}\))[^)]*\)\s*$/,
      ''
    ).trim();

    if (!token || token.length > 36) continue;
    if (/[—–]|\blet['’]?s\b|\bemit\s+/i.test(token)) continue;
    if (!STATUTORY_PINPOINT_REGEX.test(token) && !STATUTORY_CONTAINER_REGEX.test(token)) {
      continue;
    }

    const key = token.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(token);
    }
  }

  return out;
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const s = cleanNonPlaceholderString(item);
    if (!s) continue;
    const key = s.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(s);
    }
  }
  return out;
}

export function detectLegalClaimType(
  question: string,
  factSummary?: string,
  explicit?: LegalClaimType
): Exclude<LegalClaimType, 'auto'> {
  if (explicit && explicit !== 'auto') return explicit;
  const hay = `${question} ${factSummary || ''}`.toLowerCase();

  const hasEquity =
    /\b(equit(?:y|able)|fiduciary|constructive trust|resulting trust|barnes v addy|knowing receipt|knowing assistance|estoppel|promissory estoppel|proprietary estoppel|unconscionable|undue influence|laches|acquiescence|unclean hands|account of profits|equitable compensation|subrogation|tracing|marshalling|confidential information|breach of confidence|garcia v nab|giumelli|muschinski|breen v williams|farah constructions)\b/.test(
      hay
    );
  const hasCommonLaw =
    /\b(common law|negligence|duty of care|tort|deceit|nuisance|trespass|conversion|detinue|defamation|contract|breach of contract|repudiation|frustration|remoteness|restitution|unjust enrichment|money had and received|quantum meruit|misrepresentation|indemnity|bailment|vicarious liability|pure economic loss|sullivan v moody)\b/.test(
      hay
    );
  const hasStatutory =
    /\b(act\s+\d{4}|section\s+\d|s\s*\d+|australian consumer law|acl\b|corporations act|competition and consumer act|fair work act|civil liability act|wrongs act|real property act|transfer of land act|ppsa\b|personal property securities|evidence act|limitation act|trade practices act)\b/.test(
      hay
    );

  const count = Number(hasEquity) + Number(hasCommonLaw) + Number(hasStatutory);
  if (count >= 2) return 'mixed';
  if (hasEquity) return 'equity';
  if (hasCommonLaw) return 'common_law';
  if (hasStatutory) return 'statutory';
  return 'mixed';
}

export function normalizeElementList(raw: unknown, prefix: string): LegalElementSpec[] {
  if (!Array.isArray(raw)) return [];
  const out: LegalElementSpec[] = [];
  raw.forEach((item, idx) => {
    if (!item || typeof item !== 'object') return;
    const rec = item as Record<string, unknown>;
    const label = String(rec.label ?? '').trim();
    const legalTest = String(rec.legalTest ?? '').trim();
    if (!label && !legalTest) return;

    const burdenRaw = String(rec.burdenOfProof ?? '').toLowerCase();
    const burdenOfProof: LegalElementSpec['burdenOfProof'] =
      burdenRaw === 'defendant' || burdenRaw === 'shifting' ? burdenRaw : 'plaintiff';

    const stdRaw = String(rec.standardOfProof ?? '').toLowerCase();
    const standardOfProof: LegalElementSpec['standardOfProof'] =
      stdRaw === 'briginshaw_s140_2' ? 'briginshaw_s140_2' : 'balance_of_probabilities';

    const rawAuths = Array.isArray(rec.verifiedAuthorities) ? rec.verifiedAuthorities : [];
    const verifiedAuthorities: VerifiedAuthorityRef[] = rawAuths
      .map((a): VerifiedAuthorityRef | null => {
        if (!a || typeof a !== 'object') return null;
        const ar = a as Record<string, unknown>;
        const caseName = cleanNonPlaceholderString(ar.caseName);
        const citation = cleanNonPlaceholderString(ar.citation);
        if (!caseName && !citation) return null;
        return {
          caseName: caseName || citation,
          citation: citation || caseName,
          courtLevel: typeof ar.courtLevel === 'string' && ar.courtLevel.trim() ? ar.courtLevel.trim() : undefined,
          pinpointParagraph:
            typeof ar.pinpointParagraph === 'string' && ar.pinpointParagraph.trim()
              ? ar.pinpointParagraph.trim()
              : undefined,
          citatorVerified: false,
          judicialTreatment: 'unverified',
          bindingStatus: 'unknown',
        };
      })
      .filter((v): v is VerifiedAuthorityRef => v !== null);

    out.push({
      elementKey:
        typeof rec.elementKey === 'string' && rec.elementKey.trim()
          ? rec.elementKey.trim()
          : `${prefix}-${String(idx + 1).padStart(3, '0')}`,
      label: label || `Element ${idx + 1}`,
      legalTest: legalTest || label,
      burdenOfProof,
      standardOfProof,
      requiredFactualPredicate: String(rec.requiredFactualPredicate ?? '').trim(),
      verifiedAuthorities,
      ...(typeof rec.causationAndRemotenessTest === 'string' && rec.causationAndRemotenessTest.trim()
        ? { causationAndRemotenessTest: rec.causationAndRemotenessTest.trim() }
        : {}),
      ...(Array.isArray(rec.concurrentOrAlternativeTo) && rec.concurrentOrAlternativeTo.length > 0
        ? { concurrentOrAlternativeTo: normalizeStringArray(rec.concurrentOrAlternativeTo) }
        : {}),
      ...(typeof rec.candidateElementId === 'string' && rec.candidateElementId.trim()
        ? { candidateElementId: rec.candidateElementId.trim() }
        : {}),
      ...(typeof rec.candidateDisposition === 'string' && rec.candidateDisposition.trim()
        ? { candidateDisposition: rec.candidateDisposition.trim() }
        : {}),
    });
  });
  return out;
}

function buildEmptyFailClosedDiscoveryPayload(params: {
  jurisdictionCode: AustralianJurisdictionCode;
  applicableJurisdictions?: AustralianJurisdictionCode[];
  claimType: LegalClaimType;
  asAtDate?: string;
  coverageGaps: string[];
  auslawAdapterStatus?: AuslawAdapterRunStatus;
}): LegalDiscoveryPayload {
  const applicable =
    params.applicableJurisdictions && params.applicableJurisdictions.length > 0
      ? params.applicableJurisdictions
      : [params.jurisdictionCode];
  return {
    legalTerms: [],
    searchPhrases: [],
    searchCombinations: [],
    alternativeTerminology: [],
    jurisdictions: applicable,
    legislation: [],
    statutoryLineage: [],
    doctrines: [],
    defencesAndExceptions: [],
    limitationPeriods: [],
    excludeTerms: [],
    leadingAuthorities: [],
    factuallyRelevantQueries: [],
    commentary: [],
    coverageGaps: params.coverageGaps,
    nextToolCalls: [],
    claimType: params.claimType,
    resolvedJurisdiction: params.jurisdictionCode,
    applicableJurisdictions: applicable,
    ...(params.asAtDate ? { asAtDate: params.asAtDate } : {}),
    causesOfAction: [],
    equitableInterests: [],
    precedentLineage: [],
    jurisdictionalDivergences: [],
    equitableBarsAndDefences: [],
    remediesAndPriorities: [],
    statutoryOverlays: [],
    limitationPeriodDetails: [],
    quarantinedCitations: [],
    ...(params.auslawAdapterStatus ? { auslawAdapterStatus: params.auslawAdapterStatus } : {}),
  };
}

export function normalizeLegalDiscoveryPayload(
  structuredOutput: unknown,
  run: SearchRunRecord,
  options: {
    jurisdictionCode: AustralianJurisdictionCode;
    applicableJurisdictions?: AustralianJurisdictionCode[];
    fallbackJurisdiction?: string;
    claimType: LegalClaimType;
    asAtDate?: string;
  }
): LegalDiscoveryPayload {
  const raw =
    structuredOutput && typeof structuredOutput === 'object' && !Array.isArray(structuredOutput)
      ? (structuredOutput as Record<string, unknown>)
      : {};

  const legalTerms = normalizeStringArray(raw.legalTerms);
  for (const t of run.discoveries?.terminology || []) {
    if (t.term && !legalTerms.some((x) => x.toLowerCase() === t.term.toLowerCase())) {
      legalTerms.push(t.term);
    }
  }

  const searchPhrases = normalizeStringArray(raw.searchPhrases);
  const searchCombinations = normalizeStringArray(raw.searchCombinations);
  const alternativeTerminology = normalizeStringArray(raw.alternativeTerminology);
  const jurisdictions = normalizeStringArray(raw.jurisdictions);
  if (jurisdictions.length === 0) {
    jurisdictions.push(options.fallbackJurisdiction?.trim() || JURISDICTION_LABELS[options.jurisdictionCode]);
  }

  const legislation: LegalDiscoveryPayload['legislation'] = Array.isArray(raw.legislation)
    ? raw.legislation
        .map((item) => {
          if (!item || typeof item !== 'object') return null;
          const rec = item as Record<string, unknown>;
          const act = String(rec.act ?? '').trim();
          if (!act) return null;
          return {
            act,
            sections: sanitizeStatutorySectionTokens(rec.sections),
          };
        })
        .filter((v): v is { act: string; sections: string[] } => v !== null)
    : [];

  const statutoryLineage: LegalDiscoveryPayload['statutoryLineage'] = Array.isArray(
    raw.statutoryLineage
  )
    ? raw.statutoryLineage
        .map((item) => {
          if (!item || typeof item !== 'object') return null;
          const rec = item as Record<string, unknown>;
          const currentAct = String(rec.currentAct ?? '').trim();
          const predecessorAct = String(rec.predecessorAct ?? '').trim();
          if (!currentAct && !predecessorAct) return null;
          return {
            currentAct: currentAct || predecessorAct,
            currentSections: normalizeStringArray(rec.currentSections),
            predecessorAct: predecessorAct || currentAct,
            predecessorSections: normalizeStringArray(rec.predecessorSections),
            relationship: String(rec.relationship ?? 'replaced').trim() || 'replaced',
          };
        })
        .filter(
          (
            v
          ): v is {
            currentAct: string;
            currentSections: string[];
            predecessorAct: string;
            predecessorSections: string[];
            relationship: string;
          } => v !== null
        )
    : [];

  const doctrines = normalizeStringArray(raw.doctrines);
  const defencesAndExceptions = normalizeStringArray(raw.defencesAndExceptions);
  const excludeTerms = normalizeStringArray(raw.excludeTerms);

  const leadingAuthorities: LeadingAuthorityRecord[] = Array.isArray(
    raw.leadingAuthorities
  )
    ? raw.leadingAuthorities
        .map((item): LeadingAuthorityRecord | null => {
          if (!item || typeof item !== 'object') return null;
          const rec = item as Record<string, unknown>;
          const caseName = cleanNonPlaceholderString(rec.caseName);
          const neutralCitation = cleanNonPlaceholderString(rec.neutralCitation);
          if (!caseName && !neutralCitation) return null;
          return {
            caseName: caseName || neutralCitation,
            neutralCitation: neutralCitation || caseName,
            courtLevel: String(rec.courtLevel ?? '').trim() || 'Unknown',
            bindingStatus: 'unknown',
            verifiedInSources: false,
            officialDomainVerified: false,
            citatorVerified: false,
            judicialTreatment: 'unverified',
          };
        })
        .filter((v): v is LeadingAuthorityRecord => v !== null)
    : [];

  const causesOfAction: CauseOfActionSpec[] = Array.isArray(raw.causesOfAction)
    ? raw.causesOfAction
        .map((item, idx): CauseOfActionSpec | null => {
          if (!item || typeof item !== 'object') return null;
          const rec = item as Record<string, unknown>;
          const name = String(rec.name ?? '').trim();
          if (!name) return null;
          const catRaw = String(rec.category ?? '').toLowerCase();
          const elements = normalizeElementList(rec.elements, 'ELM');
          const primaryAuthText = elements
            .flatMap((el) => el.verifiedAuthorities || [])
            .map((auth) => `${auth.caseName || ''} ${auth.citation || ''}`.trim())
            .filter(Boolean)[0] || '';
          const isExpressNonStatutory =
            /\b(deceit|fraudulent misrepresentation|negligent misstatement|negligence|breach of contract|collateral warranty|contractual|unjust enrichment|restitution|estoppel|fiduciary|trust|trespass|nuisance|conversion|defamation)\b/i.test(
              name
            );
          const hasStatutorySignal =
            /\b(?:ACL|Australian Consumer Law|[A-Z][A-Za-z0-9'&-]{0,30}(?:\s+(?:of|and|the|for|in|on|to|with|by|at|or|as|a|an|\([A-Za-z0-9\s'&-]{1,45}\)|[A-Z][A-Za-z0-9'&-]{0,30})){0,10}\s+(?:Act|Code|Regulations?|Rules|Ordinance)\s+(?:1[5-9]|20)\d{2})\b/i.test(
              name
            ) ||
            (/\b(?:ACL|Australian Consumer Law|[A-Z][A-Za-z0-9'&-]{0,30}(?:\s+(?:of|and|the|for|in|on|to|with|by|at|or|as|a|an|\([A-Za-z0-9\s'&-]{1,45}\)|[A-Z][A-Za-z0-9'&-]{0,30})){0,10}\s+(?:Act|Code|Regulations?|Rules|Ordinance)\s+(?:1[5-9]|20)\d{2})\b/i.test(
              primaryAuthText
            ) &&
              !/\[\d{4}\]\s+[A-Z]{2,8}\s+\d+|\(\d{4}\)\s+\d+\s+[A-Z]{2,8}\s+\d+/.test(primaryAuthText));
          const category: CauseOfActionSpec['category'] =
            catRaw === 'statutory' || (!isExpressNonStatutory && hasStatutorySignal)
              ? 'statutory'
              : catRaw === 'contract' || catRaw === 'tort' || catRaw === 'restitution'
                ? catRaw
                : 'common_law';
          return {
            id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `COA-${String(idx + 1).padStart(3, '0')}`,
            name,
            category,
            jurisdiction: String(rec.jurisdiction ?? options.jurisdictionCode).trim() || options.jurisdictionCode,
            elements: normalizeElementList(rec.elements, 'ELM'),
            ...(typeof rec.causationAndRemotenessTest === 'string' && rec.causationAndRemotenessTest.trim()
              ? { causationAndRemotenessTest: rec.causationAndRemotenessTest.trim() }
              : {}),
            ...(Array.isArray(rec.concurrentOrAlternativeTo) && rec.concurrentOrAlternativeTo.length > 0
              ? { concurrentOrAlternativeTo: normalizeStringArray(rec.concurrentOrAlternativeTo) }
              : {}),
          };
        })
        .filter((v): v is CauseOfActionSpec => v !== null)
    : [];

  const equitableInterests: EquitableInterestSpec[] = Array.isArray(raw.equitableInterests)
    ? raw.equitableInterests
        .map((item, idx): EquitableInterestSpec | null => {
          if (!item || typeof item !== 'object') return null;
          const rec = item as Record<string, unknown>;
          const name = String(rec.name ?? '').trim();
          if (!name) return null;
          const typeRaw = String(rec.interestType ?? '').toLowerCase();
          const interestType: EquitableInterestSpec['interestType'] =
            typeRaw === 'personal' || typeRaw === 'proprietary' ? typeRaw : 'hybrid';
          return {
            id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `EQI-${String(idx + 1).padStart(3, '0')}`,
            name,
            interestType,
            elements: normalizeElementList(rec.elements, 'ELM'),
            thresholdRequirements: normalizeStringArray(rec.thresholdRequirements),
            ...(typeof rec.priorityAndNoticeRules === 'string' && rec.priorityAndNoticeRules.trim()
              ? { priorityAndNoticeRules: rec.priorityAndNoticeRules.trim() }
              : {}),
          };
        })
        .filter((v): v is EquitableInterestSpec => v !== null)
    : [];

  const precedentLineage: PrecedentLineageEntry[] = Array.isArray(raw.precedentLineage)
    ? raw.precedentLineage
        .map((item): PrecedentLineageEntry | null => {
          if (!item || typeof item !== 'object') return null;
          const rec = item as Record<string, unknown>;
          const authority = cleanNonPlaceholderString(rec.authority);
          const citation = cleanNonPlaceholderString(rec.citation);
          if (!authority && !citation) return null;
          const roleRaw = String(rec.role ?? '').toLowerCase();
          const role: PrecedentLineageEntry['role'] =
            roleRaw === 'foundational' ||
            roleRaw === 'high_court_reception' ||
            roleRaw === 'binding_intermediate' ||
            roleRaw === 'statutory_modification'
              ? roleRaw
              : 'high_court_reception';
          return {
            authority: authority || citation,
            citation: citation || authority,
            court: String(rec.court ?? '').trim() || 'Unknown',
            ...(rec.year !== undefined && String(rec.year).trim() ? { year: String(rec.year).trim() } : {}),
            role,
            proposition: String(rec.proposition ?? '').trim(),
            ...(typeof rec.pinpointParagraph === 'string' && rec.pinpointParagraph.trim()
              ? { pinpointParagraph: rec.pinpointParagraph.trim() }
              : {}),
          };
        })
        .filter((v): v is PrecedentLineageEntry => v !== null)
    : [];

  const jurisdictionalDivergences: JurisdictionalDivergenceSpec[] = Array.isArray(
    raw.jurisdictionalDivergences
  )
    ? raw.jurisdictionalDivergences
        .map((item): JurisdictionalDivergenceSpec | null => {
          if (!item || typeof item !== 'object') return null;
          const rec = item as Record<string, unknown>;
          const topic = String(rec.topic ?? '').trim();
          const australianPosition = String(rec.australianPosition ?? '').trim();
          if (!topic || !australianPosition) return null;
          return {
            topic,
            australianPosition,
            divergentJurisdiction: String(rec.divergentJurisdiction ?? 'United Kingdom').trim(),
            divergentPosition: String(rec.divergentPosition ?? '').trim(),
            leadingAustralianAuthority: String(rec.leadingAustralianAuthority ?? '').trim(),
            practicalImpact: String(rec.practicalImpact ?? '').trim(),
          };
        })
        .filter((v): v is JurisdictionalDivergenceSpec => v !== null)
    : [];

  const equitableBarsAndDefences: EquitableBarOrDefenceSpec[] = Array.isArray(
    raw.equitableBarsAndDefences
  )
    ? raw.equitableBarsAndDefences
        .map((item): EquitableBarOrDefenceSpec | null => {
          if (!item || typeof item !== 'object') return null;
          const rec = item as Record<string, unknown>;
          const name = String(rec.name ?? '').trim();
          if (!name) return null;
          const catRaw = String(rec.category ?? '').toLowerCase();
          const category: EquitableBarOrDefenceSpec['category'] =
            catRaw === 'equitable_bar' || catRaw === 'common_law_defence' || catRaw === 'statutory_defence'
              ? catRaw
              : 'equitable_bar';
          const bRaw = String(rec.burdenOfProof ?? '').toLowerCase();
          const burdenOfProof: EquitableBarOrDefenceSpec['burdenOfProof'] =
            bRaw === 'plaintiff' || bRaw === 'shifting' ? bRaw : 'defendant';
          return {
            name,
            category,
            appliesTo: normalizeStringArray(rec.appliesTo),
            elementsOrTest: String(rec.elementsOrTest ?? '').trim(),
            burdenOfProof,
            keyAuthorities: normalizeStringArray(rec.keyAuthorities),
          };
        })
        .filter((v): v is EquitableBarOrDefenceSpec => v !== null)
    : [];

  const remediesAndPriorities: RemedyAndPrioritySpec[] = Array.isArray(raw.remediesAndPriorities)
    ? raw.remediesAndPriorities
        .map((item): RemedyAndPrioritySpec | null => {
          if (!item || typeof item !== 'object') return null;
          const rec = item as Record<string, unknown>;
          const remedy = String(rec.remedy ?? '').trim();
          if (!remedy) return null;
          const natRaw = String(rec.nature ?? '').toLowerCase();
          const nature: RemedyAndPrioritySpec['nature'] =
            natRaw === 'personal' || natRaw === 'proprietary' || natRaw === 'declaratory'
              ? natRaw
              : 'hybrid';
          return {
            remedy,
            nature,
            ...(typeof rec.electionRequired === 'boolean' ? { electionRequired: rec.electionRequired } : {}),
            ...(typeof rec.doubleRecoveryBar === 'string' && rec.doubleRecoveryBar.trim()
              ? { doubleRecoveryBar: rec.doubleRecoveryBar.trim() }
              : {}),
            ...(typeof rec.priorityAndThirdPartyRules === 'string' && rec.priorityAndThirdPartyRules.trim()
              ? { priorityAndThirdPartyRules: rec.priorityAndThirdPartyRules.trim() }
              : {}),
            statuteOrEquityBasis: String(rec.statuteOrEquityBasis ?? '').trim(),
            ...(typeof rec.quantifiedLedgerApplication === 'string' &&
            rec.quantifiedLedgerApplication.trim()
              ? { quantifiedLedgerApplication: rec.quantifiedLedgerApplication.trim() }
              : {}),
          };
        })
        .filter((v): v is RemedyAndPrioritySpec => v !== null)
    : [];

  const statutoryOverlays: StatutoryOverlaySpec[] = Array.isArray(raw.statutoryOverlays)
    ? raw.statutoryOverlays
        .map((item): StatutoryOverlaySpec | null => {
          if (!item || typeof item !== 'object') return null;
          const rec = item as Record<string, unknown>;
          const act = String(rec.act ?? '').trim();
          if (!act) return null;
          return {
            act,
            jurisdiction: String(rec.jurisdiction ?? options.jurisdictionCode).trim() || options.jurisdictionCode,
            sections: sanitizeStatutorySectionTokens(rec.sections),
            effectOnNonStatutoryClaim: String(rec.effectOnNonStatutoryClaim ?? '').trim(),
            ...(options.asAtDate ? { asAtDate: options.asAtDate } : {}),
          };
        })
        .filter((v): v is StatutoryOverlaySpec => v !== null)
    : [];

  const limitationPeriodDetails: LimitationPeriodSpec[] = Array.isArray(raw.limitationPeriodDetails)
    ? raw.limitationPeriodDetails
        .map((item): LimitationPeriodSpec | null => {
          if (!item || typeof item !== 'object') return null;
          const rec = item as Record<string, unknown>;
          const period = String(rec.period ?? '').trim();
          const claimOrDoctrine = String(rec.claimOrDoctrine ?? '').trim();
          if (!period && !claimOrDoctrine) return null;
          return {
            jurisdiction: String(rec.jurisdiction ?? options.jurisdictionCode).trim() || options.jurisdictionCode,
            claimOrDoctrine: claimOrDoctrine || 'General',
            period: period || 'See statutory limitation Act / equitable laches',
            statuteOrEquitableRule: String(rec.statuteOrEquitableRule ?? '').trim(),
            triggerEvent: String(rec.triggerEvent ?? '').trim(),
            ...(typeof rec.fraudOrConcealmentPostponement === 'string' &&
            rec.fraudOrConcealmentPostponement.trim()
              ? { fraudOrConcealmentPostponement: rec.fraudOrConcealmentPostponement.trim() }
              : {}),
            ...(typeof rec.equitableLachesAnalogy === 'string' && rec.equitableLachesAnalogy.trim()
              ? { equitableLachesAnalogy: rec.equitableLachesAnalogy.trim() }
              : {}),
            ...(options.asAtDate ? { asAtVerificationNote: `As at ${options.asAtDate}` } : {}),
          };
        })
        .filter((v): v is LimitationPeriodSpec => v !== null)
    : [];

  // Keep limitationPeriods: string[] strictly backward compatible while enriching from limitationPeriodDetails
  const limitationPeriods = normalizeStringArray([
    ...(Array.isArray(raw.limitationPeriods) ? raw.limitationPeriods : []),
    ...limitationPeriodDetails.map(
      (lp) =>
        `${lp.claimOrDoctrine} (${String(lp.jurisdiction).toUpperCase()}): ${lp.period} — ${lp.statuteOrEquitableRule}${lp.triggerEvent ? ` (trigger: ${lp.triggerEvent})` : ''}`
    ),
  ]);

  const factuallyRelevantQueries = normalizeStringArray(raw.factuallyRelevantQueries);
  const commentary = normalizeStringArray(raw.commentary);

  const coverageGaps = normalizeStringArray([
    ...(Array.isArray(raw.coverageGaps) ? raw.coverageGaps : []),
    ...(run.epistemic?.coverageGaps || []),
  ]);

  const nextToolCalls = Array.isArray(run.llmEnvelope?.nextToolCalls)
    ? run.llmEnvelope.nextToolCalls
    : [];

  return {
    legalTerms,
    searchPhrases,
    searchCombinations,
    alternativeTerminology,
    jurisdictions,
    legislation,
    statutoryLineage,
    doctrines,
    defencesAndExceptions,
    limitationPeriods,
    excludeTerms,
    leadingAuthorities,
    factuallyRelevantQueries,
    commentary,
    coverageGaps,
    nextToolCalls,
    claimType: options.claimType,
    resolvedJurisdiction: options.jurisdictionCode,
    applicableJurisdictions:
      options.applicableJurisdictions && options.applicableJurisdictions.length > 0
        ? options.applicableJurisdictions
        : [options.jurisdictionCode],
    ...(options.asAtDate ? { asAtDate: options.asAtDate } : {}),
    causesOfAction,
    equitableInterests,
    precedentLineage,
    jurisdictionalDivergences,
    equitableBarsAndDefences,
    remediesAndPriorities,
    statutoryOverlays,
    limitationPeriodDetails,
    quarantinedCitations: [],
  };
}

export interface LegalDiscoveryParams {
  question: string;
  jurisdiction?: string;
  applicableJurisdictions?: string[];
  jurisdictionProfile?: Record<string, unknown>;
  factSummary?: string;
  claimType?: LegalClaimType;
  asAtDate?: string;
  enableAuslawAdapter?: boolean;
  auslawBaseUrlOverride?: string;
  searchDepth?: SearchDepthMode;
  model?: SearchModelId;
  extractionModel?: AnalysisModelId;
  auditingModel?: AnalysisModelId;
  allowedDomains?: string[];
  blockedDomains?: string[];
  strictDomains?: boolean;
  recencyWindow?: RecencyWindow;
  thinkingLevel?: SearchRunConfig['thinkingLevel'];
}

const AUSLAW_SEARCH_BOILERPLATE_PATTERNS: RegExp[] = [
  /\b(?:conduct|perform|run|execute)\s+(?:australian\s+)?legal\s+discovery(?:\s+(?:for|on|into|regarding|about))?\b/gi,
  /\b(?:extract|identify|list|provide|return|output|generate|include|ensure|flag|map)\s+(?:strictly\s+grounded\s+)?(?:all\s+)?(?:causes?\s+of\s+action|equitable\s+interests?|legal\s+elements?|precedent\s+lineage|jurisdictional\s+divergences?|equitable\s+bars|limitation\s+periods?|verified\s+authorities|coverage\s+gaps?|json|schema|elm-\d+|elm-###|evt-\d+|evt-###)\b/gi,
  /\b(?:research\s+question|fact\s+summary|target\s+jurisdiction|claim\s+type|as\s+at\s+date|instructions?|requirements?|output\s+format)\s*:/gi,
  /\b(?:please\s+(?:analyse|analyze|research|identify|find|explain|summarise|summarize)|under\s+australian\s+law|in\s+accordance\s+with\s+australian\s+law|strictly\s+in\s+retrieved\s+sources)\b/gi,
  /\b(?:stage\s*[123][a-d]?|causesOfAction|equitableInterests|verifiedAuthorities|precedentLineage|jurisdictionalDivergences|equitableBarsAndDefences|remediesAndPriorities|statutoryOverlays|limitationPeriods|coverageGaps|standardOfProof|briginshaw_s140_2|causationAndRemotenessTest|concurrentOrAlternativeTo)\b/g,
];

const AUSLAW_SEARCH_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'onto', 'upon',
  'about', 'above', 'below', 'under', 'over', 'between', 'among', 'through',
  'where', 'when', 'which', 'what', 'whose', 'whom', 'whether', 'while',
  'have', 'has', 'had', 'were', 'was', 'are', 'been', 'being', 'will', 'would',
  'could', 'should', 'must', 'may', 'might', 'can', 'does', 'did', 'doing',
  'such', 'only', 'also', 'both', 'each', 'every', 'other', 'another', 'some',
  'any', 'all', 'not', 'but', 'than', 'then', 'there', 'their', 'they', 'them',
  'here', 'these', 'those', 'very', 'more', 'most', 'less', 'well', 'use', 'using',
]);

const AUSLAW_PROMPT_ENGINEERING_WORDS = new Set([
  'equitable',
  'remedies',
  'priorities',
  'identify',
  'australian',
  'doctrines',
]);

/**
 * Strips prompt-engineering boilerplate and extracts concise legal/factual keywords
 * plus jurisdiction and statute cues for AusLaw :9025 `/api/cases/search`.
 */
export function buildCleanAuslawSearchQuery(
  question: string,
  factSummary?: string,
  claimType?: LegalClaimType
): string {
  const stripRoleLegendAndTags = (input: string): string =>
    String(input || '')
      .replace(/Party\s*&\s*Officer\s+Role\s+Legend\s*:[\s\S]*?(?=\n\s*\n|$)/gi, ' ')
      .replace(/\[(?:APPLICANT|RESPONDENT|OFFICER_\d+|PARTY_\d+|WITNESS_\d+|REG_ID)\]/gi, ' ')
      .replace(/\b(?:EVT|CTR|GAP)-\d+\b/gi, ' ');

  const stripBoilerplate = (input: string): string => {
    let cleaned = stripRoleLegendAndTags(input)
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/[*_`#>|[\]{}]/g, ' ')
      .replace(/^\s*[-*\d.)]+\s+/gm, ' ');
    for (const pattern of AUSLAW_SEARCH_BOILERPLATE_PATTERNS) {
      cleaned = cleaned.replace(pattern, ' ');
    }
    return cleaned.replace(/\s+/g, ' ').trim();
  };

  const primary = stripBoilerplate(question);
  const secondaryRaw = stripRoleLegendAndTags(factSummary || '');
  const secondarySegments = secondaryRaw
    .split(/\n+|(?<=[.!?])\s+/)
    .map((seg) => stripBoilerplate(seg))
    .filter((seg) => seg.length >= 4);

  // Preserve explicit statute/section and jurisdiction cues first
  const combinedRaw = [stripRoleLegendAndTags(question), secondaryRaw].filter(Boolean).join(' ');
  const cueMatches: string[] = [];
  const statuteMatches =
    combinedRaw.match(
      /\b(?:[A-Z][A-Za-z0-9'&-]{0,30}(?:\s+(?:of|and|the|for|in|on|to|with|by|at|or|as|a|an|\([A-Za-z0-9\s'&-]{1,45}\)|[A-Z][A-Za-z0-9'&-]{0,30})){0,10}\s+(?:Act|Code|Regulations?|Rules|Ordinance)\s+(?:1[5-9]|20)\d{2}(?:\s*\((?:Cth|NSW|Vic|Qld|WA|SA|Tas|ACT|NT)\))?|s{1,2}\s+\d+(?:-\d+)?[A-Za-z0-9()]*|Schedule\s+\d+[A-Za-z]?)\b/g
    ) || [];
  for (const m of statuteMatches.slice(0, 3)) {
    const trimmed = m.trim();
    if (trimmed) cueMatches.push(trimmed);
  }

  const jurMatches =
    combinedRaw.match(/\b(?:Cth|NSW|Vic|Qld|WA|SA|Tas|ACT|NT|Commonwealth)\b/g) || [];
  for (const j of jurMatches.slice(0, 2)) {
    cueMatches.push(j);
  }

  const tokenize = (text: string): string[] =>
    text
      .replace(/[,;:.!?()/"']/g, ' ')
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(
        (t) =>
          t.length >= 2 &&
          !AUSLAW_SEARCH_STOPWORDS.has(t.toLowerCase()) &&
          !AUSLAW_PROMPT_ENGINEERING_WORDS.has(t.toLowerCase())
      );

  const primaryTokens = tokenize(primary);
  const segmentTokenLists = secondarySegments.map((seg) => tokenize(seg)).filter((arr) => arr.length > 0);
  const secondaryTokens: string[] = [];
  if (segmentTokenLists.length > 0) {
    const maxLen = Math.max(...segmentTokenLists.map((a) => a.length));
    for (let i = 0; i < maxLen; i++) {
      for (const arr of segmentTokenLists) {
        if (i < arr.length) {
          secondaryTokens.push(arr[i]);
        }
      }
    }
  }

  const selected: string[] = [];
  const seen = new Set<string>();
  const addToken = (tok: string): boolean => {
    const key = tok.toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    selected.push(tok);
    return true;
  };

  let primaryCount = 0;
  for (const tok of primaryTokens) {
    if (addToken(tok)) {
      primaryCount += 1;
      if (primaryCount >= 8) break;
    }
  }

  let secondaryCount = 0;
  for (const tok of secondaryTokens) {
    if (addToken(tok)) {
      secondaryCount += 1;
      if (secondaryCount >= 9) break;
    }
  }

  for (const cue of cueMatches) {
    for (const part of cue.split(/\s+/)) {
      if (AUSLAW_SEARCH_STOPWORDS.has(part.toLowerCase())) continue;
      addToken(part);
    }
  }

  if (selected.length === 0 && claimType && claimType !== 'auto') {
    addToken(claimType.replace(/_/g, ' '));
  }

  const result = selected.join(' ').trim();
  if (result) {
    return result.slice(0, 180).trim();
  }
  return String(question || factSummary || '').replace(/\s+/g, ' ').trim().slice(0, 180);
}

export function buildLegalDiscoveryPromptSections(params: {
  question: string;
  claimType: LegalClaimType;
  jurisdictionCode: AustralianJurisdictionCode;
  jurisdictionDisplay: string;
  applicableJurisdictions?: AustralianJurisdictionCode[];
  jurisdictionProfile?: Record<string, unknown>;
  asAtDate?: string;
  factSummary?: string;
  auslawEvidenceNote?: string;
}): string[] {
  const {
    question,
    claimType,
    jurisdictionCode,
    jurisdictionDisplay,
    applicableJurisdictions,
    jurisdictionProfile,
    asAtDate,
    factSummary,
    auslawEvidenceNote,
  } = params;

  const claimTypePillarGuidance: Record<string, string> = {
    statutory:
      'Focus on statutory causes of action (causesOfAction[] with category: "statutory"), statutoryLineage[], legislation[], statutoryOverlays[], and exact Act, Schedule, and section pinpoints across the applicable Commonwealth, State, or Territory legislation. Cover primary & sibling prohibitions, deeming/evidential-onus definitions, statutory guarantees/duties, natural-person accessorial/involved liability, compensatory + ancillary variation/voiding orders, pre-judgment court interest statutes, and tax/GST overlays raised by the record. For discretionary statutory ancillary/variation/voiding remedies (e.g. setting aside or varying contracts, refusing to enforce unpaid/withheld milestones or balances), quantifiedLedgerApplication MUST state the concrete interaction with the contractual price, withheld balance, or principal sum from factSummary rather than "Not applicable".',
    common_law:
      'PILLAR PURITY: Focus strictly on common-law causes of action (causesOfAction[] with category: "common_law" | "contract" | "tort" | "restitution"). FORBID emitting category: "statutory" causes in causesOfAction[] (statutes modifying common-law claims belong in statutoryOverlays[] only). Decompose distinct contractual (express terms/warranties/milestones, and explicitly evaluate collateral contract / collateral warranty—promissory intent vs mere representation, consistency with the main contract, and interaction with entire-agreement clauses—whenever pre-contractual performance assurances precede a written commercial contract), tortious (deceit/fraudulent misrepresentation where scienter/knowledge conflicts exist, negligent misstatement/negligence), and restitutionary theories raised by the fact summary into multi-element (2-4 elements) specs, alongside precedentLineage[] and jurisdictionalDivergences[].',
    equity:
      'Focus on equitableInterests[] (personal/proprietary/hybrid), explicitly evaluating equitable rescission ab initio (fraudulent or innocent inducement, substantial restitutio in integrum with pecuniary allowances, affirmation/election bars) alongside equitable estoppel, fiduciary/accessorial liability, unconscionable dealing, and personal vs proprietary equitable remedies warranted by the facts, precedentLineage[] in exclusive/concurrent equitable jurisdiction, equitableBarsAndDefences[] (requiring fact-specific evaluation of affirmation/election by continued use or delay, impossibility of restitutio in integrum & pecuniary adjustments, and laches referencing concrete facts/dates from factSummary and verified authorities in keyAuthorities[]), remediesAndPriorities[] (including election between personal and proprietary relief), and briginshaw_s140_2 where dishonesty/fraud is alleged.',
    mixed:
      'Cover both statutory causes of action (category: "statutory", including primary/sibling prohibitions, accessorial liability, ancillary variation/voiding orders, interest, and tax/GST overlays where raised) and concurrent/alternative common-law or equitable claims (contract, tort, restitution, equitableInterests[] including equitable rescission ab initio where raised), mapping concurrentOrAlternativeTo[] and statutory/equitable/common-law interplay.',
  };
  const activeClaimGuidance = claimTypePillarGuidance[claimType] || claimTypePillarGuidance.mixed;

  const applicableJurLine =
    applicableJurisdictions && applicableJurisdictions.length > 0
      ? `Applicable Jurisdictions (Governing Law & Forum Scope): ${applicableJurisdictions.map((j) => j.toUpperCase()).join(', ')}`
      : '';
  const profileSummary =
    jurisdictionProfile && Object.keys(jurisdictionProfile).length > 0
      ? `Jurisdiction & Forum Context: ${JSON.stringify(jurisdictionProfile)}`
      : '';

  return [
    `Conduct Australian legal discovery (claimType=${claimType}, jurisdiction=${jurisdictionCode.toUpperCase()} / ${jurisdictionDisplay}${asAtDate ? `, point-in-time asAtDate=${asAtDate}` : ''}) for the following legal research question.`,
    `Research Question: ${question}`,
    `Target Jurisdiction: ${jurisdictionDisplay} (canonical code: ${jurisdictionCode})`,
    ...(applicableJurLine ? [applicableJurLine] : []),
    ...(profileSummary ? [profileSummary] : []),
    `Claim-Type Pillar Focus (${claimType}): ${activeClaimGuidance}`,
    ...(factSummary ? [`Fact Summary / Pre-Verified Chronology Context:\n${factSummary}`] : []),
    ...(auslawEvidenceNote ? [auslawEvidenceNote] : []),
    `Extract strictly grounded Australian legal doctrine covering only the claims, doctrines, and statutes raised by the facts across all 9 Australian jurisdictions (cth, nsw, vic, qld, wa, sa, tas, act, nt) and all relevant practice areas:
1. Causes of Action (causesOfAction[]): statutory ("statutory") and common law ("common_law", "contract", "tort", "restitution") claims with Stage-3 ELM-### elements (2-4 elements per cause where supported: elementKey, label, legalTest, burdenOfProof, standardOfProof, requiredFactualPredicate, verifiedAuthorities[], causationAndRemotenessTest, concurrentOrAlternativeTo[]). Each element's verifiedAuthorities[] must contain ONLY authorities directly supporting that specific cause of action and element doctrine (NEVER pad unrelated doctrines with authorities from other causes or pillars), and whenever a verified authority for that cause/doctrine exists in the retrieved sources, attach 1–3 verified authorities directly onto EVERY element's verifiedAuthorities[] (do NOT leave verifiedAuthorities: [] on elements of a cause that has verified leading authorities, especially deceit, statutory misleading conduct, collateral warranty, and equitable rescission). Whenever officer or director conduct is raised by the facts, explicitly extract statutory accessorial / officer involvement liability alongside primary corporate contraventions.
2. Equitable Interests & Doctrines (equitableInterests[]): where raised by the facts, personal/proprietary/hybrid interests (including equitable rescission ab initio with restitutio in integrum, affirmation/election bars, and pecuniary adjustments, equitable estoppel, fiduciary/accessorial claims, unconscionable dealing, and constructive/resulting trusts or liens), ELM-### elements (whenever a verified authority for that doctrine exists in the retrieved sources, attach 1–3 verified authorities directly onto EVERY element's verifiedAuthorities[]—do NOT leave verifiedAuthorities: [] when verified leading authorities exist), thresholdRequirements[], and priorityAndNoticeRules.
3. Precedent Lineage (precedentLineage[]): foundational authorities through High Court of Australia reception, binding intermediate appellate authority, and statutory modification relevant to the matter.
4. Jurisdictional Divergences (jurisdictionalDivergences[]): contrast governing Australian doctrine with materially divergent UK/US or interstate/territory rules engaged by the claim family (including, whenever statutory misleading, consumer, or commercial prohibitions are raised, statutory strict-liability vs fault-based or scienter UK/US divergences). NEVER present rejected overseas doctrine as binding Australian law.
5. Equitable Bars & Defences (equitableBarsAndDefences[]): applicable equitable bars, common-law defences, and statutory defences raised by the facts (e.g. laches, acquiescence, unclean hands, affirmation/election, change of position, bona fide purchaser for value without notice, hardship, contributory negligence, proportionate liability, illegality, limitation bars, or contractual disclaimer, entire-agreement, non-reliance, and exclusion clauses—explicitly distinguishing their legal effect on common-law collateral warranties (where inconsistency with the main contract or an entire-agreement clause may bar a collateral warranty) vs statutory misleading-conduct prohibitions (where contracting out is void, so clauses operate only as factual evidence on causation/reliance); and whenever rescission is raised, explicitly require fact-specific evaluation of equitable rescission bars including affirmation via continued performance/use or delay, impossibility of restitutio in integrum, and pecuniary adjustments for installation/retrofit/use, as well as laches, referencing concrete facts/dates from factSummary and verified authorities in keyAuthorities[]).
6. Remedies & Priorities (remediesAndPriorities[]): personal vs proprietary remedies, election requirements, double-recovery bars, and statutory/register priorities where relevant. When equitable rescission ab initio is pleaded concurrently with common-law/tortious damages, electionRequired must be true on damages remedies that are mutually exclusive with rescission ab initio. When factSummary contains quantitative financial, tax, debt, withheld-milestone, or interest figures, populate quantifiedLedgerApplication: for monetary remedies reconcile the exact principal, offset/withheld, GST/tax, and interest sums from factSummary; for discretionary statutory ancillary/variation/voiding remedies (e.g. setting aside or varying contracts, refusing to enforce unpaid/withheld milestones or balances) state the concrete interaction with the contractual price, withheld balance, or principal sum from factSummary rather than "Not applicable"; for purely declaratory/injunctive non-monetary remedies, state their interaction with the principal/restitution sums or "Not applicable — non-monetary relief" rather than fabricating dollar amounts.
7. Statutory Overlays (statutoryOverlays[]) & Legislation (legislation[], statutoryLineage[]): applicable Commonwealth, State, or Territory statutes modifying or interacting with claims raised by the facts. Pure common-law/equity claims do NOT require statutoryLineage[].
8. Limitation Periods (limitationPeriods[] + limitationPeriodDetails[]): jurisdiction-specific statutory limitation periods, equitable laches / statutory-analogy rules, accrual triggers, and fraud/concealment postponement.
9. Australian Legal Accuracy Guardrails:
   (i) causationAndRemotenessTest must state causal nexus & remoteness/scope-of-liability only (never evidential onus shifts);
   (ii) attach standardOfProof: "briginshaw_s140_2" / Evidence Act s 140(2) ONLY to fraud, deceit, dishonesty, or serious misconduct;
   (iii) contributory negligence does not apply to strict contractual obligations at Australian common law (where no concurrent tortious duty of care exists), and federal statutory apportionment (carving out intentional/fraudulent contraventions) must be distinguished from State/Territory Civil Liability/Wrongs Acts;
   (iv) limitationPeriodDetails must distinguish contract breach accrual from first accrual of actual, non-contingent loss (never "awareness of damage" unless an express statutory discoverability or fraud/concealment postponement rule applies) and bind limitation periods to remedial sections rather than bare prohibition sections;
   (v) jurisdictionalDivergences must contrast governing Australian doctrine with materially divergent UK/US or interstate rules engaged by the claim family.
10. ZERO FABRICATED CITATIONS & ZERO PLACEHOLDERS: NEVER include any case or citation in leadingAuthorities[], precedentLineage[], or elements[].verifiedAuthorities[] unless verified in retrieved sources, and NEVER pad unrelated elements with cross-doctrine authorities. NEVER emit "Unverified in retrieved sources" or "Unverified..." placeholder strings inside authority arrays or citation fields (emit [] instead). If a queried case or statute is fictitious or unverified, exclude it from authority arrays and flag it explicitly in coverageGaps[] and commentary[].`,
  ];
}

const QUANTITATIVE_LEDGER_CUE_REGEX =
  /\$\d|\b(?:principal|interest|gst|invoice|withheld|damages|compensation|milestone)\b/i;

/**
 * Returns a fresh deep clone of LEGAL_DISCOVERY_RESPONSE_SCHEMA per call, dynamically
 * requiring `quantifiedLedgerApplication` on `remediesAndPriorities` items when
 * `factSummary` contains monetary/financial/ledger figures. Never mutates the module constant.
 */
export function buildLegalDiscoveryResponseSchema(factSummary?: string): Record<string, unknown> {
  const cloned = structuredClone(LEGAL_DISCOVERY_RESPONSE_SCHEMA) as Record<string, unknown>;
  if (factSummary && QUANTITATIVE_LEDGER_CUE_REGEX.test(factSummary)) {
    const props = cloned.properties as Record<string, { items?: { required?: string[] } }>;
    const requiredList = props?.remediesAndPriorities?.items?.required;
    if (Array.isArray(requiredList) && !requiredList.includes('quantifiedLedgerApplication')) {
      requiredList.push('quantifiedLedgerApplication');
    }
  }
  return cloned;
}

interface DoctrinalSearchCue {
  pillars: LegalClaimType[];
  cue: RegExp;
  query: string;
}

const AUSTRALIAN_DOCTRINAL_SEARCH_CUES: DoctrinalSearchCue[] = [
  // Contract
  {
    pillars: ['common_law', 'mixed'],
    cue: /\b(?:collateral\s+(?:contract|warranty)|pre-contractual|entire\s+agreement|promissory|oral\s+assurance)\b/i,
    query: 'collateral warranty promissory intent',
  },
  {
    pillars: ['common_law', 'mixed'],
    cue: /\b(?:entire\s+agreement|non-reliance|inconsisten(?:t|cy)|parol\s+evidence)\b/i,
    query: 'collateral contract inconsistency entire agreement',
  },
  {
    pillars: ['common_law', 'mixed'],
    cue: /\b(?:remoteness|consequential\s+loss|expectation\s+damages|mitigation|liquidated\s+damages|penalty)\b/i,
    query: 'contract damages remoteness causation',
  },
  {
    pillars: ['common_law', 'mixed'],
    cue: /\b(?:breach\s+of\s+contract|termination|repudiation|milestone|withheld|warranty|indemnity|contractual)\b/i,
    query: 'breach of contract damages',
  },
  {
    pillars: ['common_law', 'mixed'],
    cue: /\b(?:restitution|unjust\s+enrichment|failure\s+of\s+consideration|quantum\s+meruit|money\s+had\s+and\s+received)\b/i,
    query: 'unjust enrichment failure consideration',
  },
  // Tort
  {
    pillars: ['common_law', 'mixed'],
    cue: /\b(?:deceit|fraudulent\s+misrepresentation|fraud|scienter|reckless(?:ly)?|dishonest)\b/i,
    query: 'deceit fraudulent misrepresentation damages',
  },
  {
    pillars: ['common_law', 'mixed'],
    cue: /\b(?:deceit|fraudulent\s+misrepresentation|fraud|scienter|reckless(?:ly)?|dishonest)\b/i,
    query: 'deceit fraudulent misrepresentation scienter damages',
  },
  {
    pillars: ['common_law', 'mixed'],
    cue: /\b(?:negligent\s+misstatement|negligence|duty\s+of\s+care|pure\s+economic\s+loss|standard\s+of\s+care)\b/i,
    query: 'negligent misstatement economic loss',
  },
  {
    pillars: ['common_law', 'statutory', 'mixed'],
    cue: /\b(?:proportionate\s+liability|apportionment|contributory\s+negligence|concurrent\s+wrongdoer)\b/i,
    query: 'proportionate liability contributory negligence',
  },
  // Equity
  {
    pillars: ['equity', 'mixed'],
    cue: /\b(?:rescission|rescind|restitutio|ab\s+initio|fraudulent\s+inducement|misrepresentation)\b/i,
    query: 'equitable rescission restitutio integrum',
  },
  {
    pillars: ['equity', 'mixed'],
    cue: /\b(?:rescission|partial\s+rescission|rescind|restitutio(?:\s+in\s+integrum)?|ab\s+initio|fraudulent\s+inducement)\b/i,
    query: 'equitable rescission restitutio in integrum partial rescission',
  },
  {
    pillars: ['equity', 'mixed'],
    cue: /\b(?:fiduciary|conflict\s+of\s+interest|secret\s+profit|knowing\s+assistance|knowing\s+receipt|constructive\s+trust|account\s+of\s+profits)\b/i,
    query: 'fiduciary duty knowing assistance',
  },
  {
    pillars: ['equity', 'mixed'],
    cue: /\b(?:unconscionable|special\s+disadvantage|undue\s+influence|duress)\b/i,
    query: 'unconscionable dealing special disadvantage',
  },
  {
    pillars: ['equity', 'mixed'],
    cue: /\b(?:estoppel|detrimental\s+reliance|promissory\s+estoppel|proprietary\s+estoppel)\b/i,
    query: 'equitable estoppel detrimental reliance',
  },
  {
    pillars: ['equity', 'mixed'],
    cue: /\b(?:laches|acquiescence|unclean\s+hands|affirmation|election|delay)\b/i,
    query: 'equitable laches affirmation bar',
  },
  // Statutory / ACL
  {
    pillars: ['statutory', 'mixed'],
    cue: /\b(?:misleading|deceptive|future\s+matter|representation|trade\s+or\s+commerce|consumer\s+law|acl)\b/i,
    query: 'misleading deceptive conduct reliance',
  },
  {
    pillars: ['statutory', 'mixed'],
    cue: /\b(?:accessorial|involved\s+in|director|officer|knowing\s+concern|person\s+involved)\b/i,
    query: 'accessorial liability involved contravention',
  },
  {
    pillars: ['statutory', 'mixed'],
    cue: /\b(?:accessorial|involved\s+in|knowing(?:ly)?\s+concerned|actual\s+knowledge|essential\s+elements|misleading\s+conduct)\b/i,
    query: 'misleading conduct accessorial actual knowledge',
  },
  {
    pillars: ['statutory', 'mixed'],
    cue: /\b(?:ancillary\s+order|void\s+contract|vary\s+contract|statutory\s+compensation|compensatory\s+order|limitation)\b/i,
    query: 'statutory compensation ancillary orders',
  },
  {
    pillars: ['statutory', 'mixed'],
    cue: /\b(?:consumer\s+guarantee|acceptable\s+quality|fitness\s+for\s+purpose|unfair\s+contract\s+term)\b/i,
    query: 'statutory consumer guarantees remedies',
  },
  // Corporations
  {
    pillars: ['statutory', 'equity', 'mixed'],
    cue: /\b(?:insolvent\s+trading|director(?:s)?\s+dut(?:y|ies)|oppression|uncommercial\s+transaction|voidable\s+transaction|liquidation|winding\s+up|shareholder)\b/i,
    query: 'directors duties insolvent trading',
  },
  // Employment
  {
    pillars: ['statutory', 'common_law', 'mixed'],
    cue: /\b(?:unfair\s+dismissal|adverse\s+action|general\s+protections|redundancy|employment\s+contract|underpayment|restraint\s+of\s+trade)\b/i,
    query: 'unfair dismissal adverse action',
  },
  // Property & Leases
  {
    pillars: ['common_law', 'equity', 'statutory', 'mixed'],
    cue: /\b(?:lease|tenancy|torrens|indefeasibility|caveat|easement|mortgage|priority|ppsa|security\s+interest|relief\s+against\s+forfeiture)\b/i,
    query: 'torrens indefeasibility lease priority',
  },
  // Tax & GST
  {
    pillars: ['statutory', 'mixed'],
    cue: /\b(?:gst|taxable\s+supply|input\s+tax|tax\s+invoice|adjustment\s+event|assessment|deduction|income\s+tax|capital\s+gains)\b/i,
    query: 'taxable supply gst adjustment',
  },
  // Administrative Law
  {
    pillars: ['statutory', 'common_law', 'mixed'],
    cue: /\b(?:judicial\s+review|jurisdictional\s+error|procedural\s+fairness|natural\s+justice|ultra\s+vires|unreasonableness|tribunal|administrative\s+decision)\b/i,
    query: 'judicial review jurisdictional error',
  },
];

/**
 * Selects 2-4 focused 3-5-word Australian doctrinal queries per pillar matched against
 * `question + factSummary`, falling back to `primarySearchQuery` when no cues fire.
 */
export function buildFocusedDoctrinalSearchQueries(
  question: string,
  factSummary: string | undefined,
  claimType: LegalClaimType
): string[] {
  const combined = `${question || ''} ${factSummary || ''}`.trim();
  const matched: string[] = [];
  const seen = new Set<string>();

  for (const entry of AUSTRALIAN_DOCTRINAL_SEARCH_CUES) {
    if (!entry.pillars.includes(claimType)) continue;
    if (!entry.cue.test(combined)) continue;
    const key = entry.query.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    matched.push(entry.query);
    if (matched.length >= 4) break;
  }

  if (matched.length === 0) {
    const primary = buildCleanAuslawSearchQuery(question, factSummary, claimType);
    return primary ? [primary] : [];
  }

  if (matched.length === 1) {
    const primary = buildCleanAuslawSearchQuery(question, factSummary, claimType);
    if (primary && !seen.has(primary.toLowerCase())) {
      matched.push(primary);
    }
  }

  return matched.slice(0, 4);
}

export function mergePreRetrievalLeadGroups<T extends { url?: string }>(
  nonDoctrinalGroups: T[][],
  doctrinalGroups: T[][],
  maxTotal = 32,
  maxPerDoctrinalGroup = 4
): T[] {
  const merged: T[] = [];
  const seenUrls = new Set<string>();

  const tryPush = (item: T): boolean => {
    if (merged.length >= maxTotal) return false;
    if (!item.url || seenUrls.has(item.url)) return false;
    seenUrls.add(item.url);
    merged.push(item);
    return true;
  };

  // Reserve up to 3 slots per doctrinal group (capped at 12) so earlier statutory/leading-case
  // pre-retrieval results cannot starve focused doctrinal searchCases leads.
  const activeDoctrinalGroups = doctrinalGroups.filter((g) => g.length > 0);
  const doctrinalReserve = Math.min(activeDoctrinalGroups.length * 3, 12, maxTotal);
  const nonDoctrinalCap = Math.max(0, maxTotal - doctrinalReserve);

  // Pass 1: Non-doctrinal leads up to nonDoctrinalCap
  const deferredNonDoctrinal: T[] = [];
  for (const group of nonDoctrinalGroups) {
    for (const item of group) {
      if (merged.length < nonDoctrinalCap) {
        tryPush(item);
      } else {
        deferredNonDoctrinal.push(item);
      }
    }
  }

  // Pass 2: Round-robin across doctrinal groups so each contributes up to maxPerDoctrinalGroup (3-4)
  const doctrinalCounts = activeDoctrinalGroups.map(() => 0);
  const doctrinalCursors = activeDoctrinalGroups.map(() => 0);
  let progressed = true;
  while (merged.length < maxTotal && progressed) {
    progressed = false;
    for (let gIdx = 0; gIdx < activeDoctrinalGroups.length && merged.length < maxTotal; gIdx++) {
      if (doctrinalCounts[gIdx] >= maxPerDoctrinalGroup) continue;
      const group = activeDoctrinalGroups[gIdx];
      while (doctrinalCursors[gIdx] < group.length) {
        const candidate = group[doctrinalCursors[gIdx]++];
        if (tryPush(candidate)) {
          doctrinalCounts[gIdx] += 1;
          progressed = true;
          break;
        }
      }
    }
  }

  // Pass 3: Backfill any remaining capacity with deferred non-doctrinal leads
  for (const item of deferredNonDoctrinal) {
    if (merged.length >= maxTotal) break;
    tryPush(item);
  }

  return merged;
}

export async function executeLegalDiscovery(params: LegalDiscoveryParams): Promise<{
  discovery: LegalDiscoveryPayload;
  run: SearchRunRecord;
}> {
  const startedAt = Date.now();
  const question = params.question.trim();
  const jurisdictionCode = normalizeAustralianJurisdiction(params.jurisdiction);
  const applicableJurisdictions: AustralianJurisdictionCode[] = Array.from(
    new Set<AustralianJurisdictionCode>([
      jurisdictionCode,
      ...(Array.isArray(params.applicableJurisdictions)
        ? params.applicableJurisdictions.map((j) => normalizeAustralianJurisdiction(j))
        : []),
    ])
  );
  const jurisdictionDisplay = (params.jurisdiction || JURISDICTION_LABELS[jurisdictionCode]).trim();
  const factSummary = (params.factSummary || '').trim();
  const claimType = detectLegalClaimType(question, factSummary, params.claimType);
  const asAtDate =
    typeof params.asAtDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params.asAtDate.trim())
      ? params.asAtDate.trim()
      : undefined;
  const searchDepth: SearchDepthMode = params.searchDepth === 'single' ? 'single' : 'fanout';

  const explicitEnableAuslaw = params.enableAuslawAdapter === true;
  const explicitDisableAuslaw = params.enableAuslawAdapter === false;
  const auslawCfg = resolveAuslawConfig(params.auslawBaseUrlOverride);
  const shouldUseAuslaw = !explicitDisableAuslaw && (explicitEnableAuslaw || Boolean(auslawCfg));
  const auslawClient = shouldUseAuslaw
    ? createAuslawClient(params.auslawBaseUrlOverride || (explicitEnableAuslaw ? 'http://127.0.0.1:9025' : undefined))
    : null;

  let auslawReachable = false;
  let auslawHealthError: string | undefined;
  const auslawRetrievedSources: GroundedSourceItem[] = [];
  let auslawEvidenceNote = '';

  if (shouldUseAuslaw) {
    if (!auslawClient) {
      auslawHealthError = 'AUSLAW_API_BASE_URL is invalid or blocked by SSRF/loopback policy.';
    } else {
      const health = await auslawClient.health(2500);
      auslawReachable = health.reachable;
      auslawHealthError = health.error;
    }

    // Fail-closed invariant: if caller explicitly demanded enableAuslawAdapter=true and :9025 is unreachable, fail closed cleanly without fabricating doctrinal output.
    if (explicitEnableAuslaw && !auslawReachable) {
      const gapMsg = `[auslaw_adapter_unreachable] Local AusLaw :9025 adapter was explicitly enabled (enableAuslawAdapter=true) but could not be reached (${auslawHealthError || 'connection refused'}). Fail-closed: skipping Stage 2 extraction.`;
      const adapterStatus: AuslawAdapterRunStatus = {
        enabled: true,
        requestedExplicitly: true,
        reachable: false,
        baseUrl: auslawClient?.baseUrl || params.auslawBaseUrlOverride || 'http://127.0.0.1:9025',
        casesFound: 0,
        citationsChecked: 0,
        citationsVerified: 0,
        citationsQuarantined: 0,
        sectionsVerifiedAsAt: 0,
        error: auslawHealthError || 'AusLaw :9025 unreachable',
      };
      const emptyDiscovery = buildEmptyFailClosedDiscoveryPayload({
        jurisdictionCode,
        applicableJurisdictions,
        claimType,
        asAtDate,
        coverageGaps: [gapMsg],
        auslawAdapterStatus: adapterStatus,
      });
      const failConfig = mergeSearchRunConfig({
        toolName: 'discover_legal_terms',
        prompt: question,
        model: params.model || 'gemini-3.1-flash-lite',
        searchDepth,
        strictDomains: params.strictDomains ?? true,
        responseSchema: buildLegalDiscoveryResponseSchema(factSummary),
      });
      const { searchModel, extractionModel, auditingModel } = resolveStageModels(failConfig);
      const createdAt = new Date().toISOString();
      const durationMs = Date.now() - startedAt;
      const runId = crypto.randomUUID();
      const configFingerprint = computeConfigFingerprint(failConfig);
      const groundingIntegrity: GroundingIntegrityReport = {
        status: 'custom_api_failed',
        groundingRequired: true,
        sourcesRetrieved: 0,
        executedQueriesCount: 0,
        customApiCallsAttempted: 1,
        customApiCallsSucceeded: 0,
        customApiCallsFailed: 1,
        strictDomainsApplied: Boolean(params.strictDomains ?? true),
        strippedBlockedSourcesCount: 0,
        failureReason: gapMsg,
      };
      const epistemic: EpistemicReport = {
        confidence: 'low',
        confidenceRationale: gapMsg,
        coverageGaps: [gapMsg],
        conflicts: [],
        dataFreshness: {
          newestDate: '',
          oldestDate: '',
          summary: 'No sources retrieved (AusLaw :9025 unreachable).',
        },
      };
      const llmEnvelope: CompactLlmEnvelope = {
        tool: 'discover_legal_terms',
        configFingerprint,
        executedAt: createdAt,
        model: failConfig.model,
        modelsUsed: { search: searchModel, extraction: extractionModel, auditing: auditingModel },
        groundingStatus: 'grounding_failed',
        groundingFailureReason: gapMsg,
        searchDepth,
        strictCitations: true,
        structuredData: null,
        epistemic: {
          confidence: 'low',
          confidenceRationale: gapMsg,
          coverageGaps: [gapMsg],
          conflicts: [],
          dataFreshness: epistemic.dataFreshness,
        },
        verifiedClaims: [],
        sources: [],
        newTerminology: [],
        discoveries: { terminology: [], concepts: [], references: [] },
        resolvedCitations: [],
        nextToolCalls: [],
        stageMetrics: [
          {
            stageId: 'stage_1_retrieval',
            stageLabel: 'Stage 1 — Hybrid Retrieval (AusLaw :9025 Health Check)',
            status: 'failed',
            model: searchModel,
            durationMs,
            promptTokens: 0,
            candidateTokens: 0,
            totalTokens: 0,
            executedQueriesCount: 0,
            sourcesRetrievedCount: 0,
            error: auslawHealthError || 'AusLaw :9025 unreachable',
          },
          {
            stageId: 'stage_2a_extraction',
            stageLabel: 'Stage 2A — Structured Extraction',
            status: 'skipped_fail_fast',
            model: extractionModel,
            durationMs: 0,
            promptTokens: 0,
            candidateTokens: 0,
            totalTokens: 0,
            executedQueriesCount: 0,
            sourcesRetrievedCount: 0,
            skipReason: 'Fail-closed: explicit AusLaw :9025 adapter unreachable.',
          },
        ],
      };
      const failRun: SearchRunRecord = {
        id: runId,
        title: `[Legal Discovery — Fail-Closed] ${question.slice(0, 52)}`,
        createdAt,
        durationMs,
        configFingerprint,
        config: failConfig,
        resolvedPrompt: question,
        groundedAnswerText: '',
        structuredOutput: null,
        executedQueries: [],
        sources: [],
        claimMappings: [],
        epistemic,
        rubricAudit: [],
        discoveries: { terminology: [], concepts: [], references: [] },
        resolvedCitations: [],
        recommendedSearches: [],
        groundingIntegrity,
        stageMetrics: llmEnvelope.stageMetrics,
        llmEnvelope,
        tokenEstimates: { compactLlmTokens: 0, fullDebugTokens: 0, savedPercent: 0 },
        rawApiCalls: [],
      };
      return { discovery: emptyDiscovery, run: failRun };
    }

    // If reachable, run bounded parallel fast-tier `:9025` pre-retrieval calls:
    // - Up to 6 distinct statutory Acts/sections (4 explicit getLegislationSection + 2 getJadeLeadingCases)
    // - Up to 4 explicit case leads via validateCitation(lead, true)
    // - 2 fast-tier doctrinal searchCases calls (federate_austlii: false, includeJade: true)
    if (auslawClient && auslawReachable) {
      type PreRetrievalLead = {
        title: string;
        neutralCitation?: string;
        parallelCitations?: string[];
        catchwords?: string;
        court?: string;
        jurisdiction?: string;
        url: string;
        source?: string;
        excerpt?: string;
      };
      const preRetrievalTasks: Array<Promise<PreRetrievalLead[]>> = [];

      const rawEvidence = params.jurisdictionProfile?.evidence;
      const evidenceText =
        typeof rawEvidence === 'string'
          ? rawEvidence
          : Array.isArray(rawEvidence) || (rawEvidence && typeof rawEvidence === 'object')
            ? collectStringsFromUnknown(rawEvidence).join(' ')
            : '';
      const combinedStatutoryText = [question, factSummary, evidenceText].filter(Boolean).join(' ');

      const provisionMatches =
        combinedStatutoryText.match(
          /\b(?:(?:Australian\s+Consumer\s+Law|ACL|National\s+Credit\s+Code|NCC)|[A-Z][A-Za-z0-9'&-]{0,30}(?:\s+(?:of|and|the|for|in|on|to|with|by|at|or|as|a|an|\([A-Za-z0-9\s'&-]{1,45}\)|[A-Z][A-Za-z0-9'&-]{0,30})){0,10}\s+(?:Act|Code|Regulations?|Rules|Ordinance)\s+(?:1[5-9]|20)\d{2}(?:\s*\((?:Cth|NSW|Vic|Qld|WA|SA|Tas|ACT|NT)\))?)\s*(?:,?\s*(?:Schedule|Sch)\.?\s*\d+[A-Za-z]?)?\s*(?:,?\s*(?:ss?|sections?|regs?|regulations?|cls?|clauses?)\.?\s*\d+(?:-[A-Za-z0-9]+)?[A-Za-z0-9()]*)?/gi
        ) || [];

      const seenProvisions = new Set<string>();
      const statutoryTargets: Array<{ act: string; schedule?: string; section?: string; jurisdiction: string }> = [];
      for (const rawProv of provisionMatches) {
        if (statutoryTargets.length >= 6) break;
        const parsed = parseStatutoryAuthorityTarget(rawProv, undefined, jurisdictionCode);
        if (!parsed) continue;
        const effectiveJur = applicableJurisdictions.includes(
          parsed.jurisdiction as AustralianJurisdictionCode
        )
          ? parsed.jurisdiction
          : jurisdictionCode;
        const provKey = `${parsed.act.toLowerCase()}|${(parsed.schedule || '').toLowerCase()}|${parsed.section || ''}|${effectiveJur}`;
        if (seenProvisions.has(provKey)) continue;
        seenProvisions.add(provKey);
        statutoryTargets.push({ ...parsed, jurisdiction: effectiveJur });
      }

      // Pre-fetch up to 4 explicit statutory sections via getLegislationSection
      let sectionFetchCount = 0;
      for (const st of statutoryTargets) {
        if (sectionFetchCount >= 4) break;
        if (!st.section) continue;
        sectionFetchCount += 1;
        preRetrievalTasks.push(
          auslawClient
            .getLegislationSection({
              act: st.act,
              section: st.section,
              ...(st.schedule ? { schedule: st.schedule } : {}),
              jurisdiction: st.jurisdiction,
              ...(asAtDate ? { as_at: asAtDate } : {}),
            })
            .then((secRes) => {
              if (!secRes.ok || !secRes.data || secRes.data.found === false) return [];
              const d = secRes.data;
              const rawText = typeof d.text === 'string' ? d.text : typeof d.excerpt === 'string' ? d.excerpt : '';
              const url =
                (typeof d.source_url === 'string' && d.source_url) ||
                (typeof d.document_url === 'string' && d.document_url) ||
                (typeof d.canonical_url === 'string' && d.canonical_url) ||
                (typeof d.url === 'string' && d.url) ||
                '';
              if (!rawText || !url) return [];
              return [
                {
                  title: `${st.act}${st.schedule ? ` ${st.schedule}` : ''} s ${st.section}`,
                  jurisdiction: st.jurisdiction,
                  url,
                  source: 'legislation',
                  excerpt: rawText.replace(/\s+/g, ' ').trim().slice(0, 220),
                },
              ];
            })
            .catch(() => [])
        );
      }

      // Pre-fetch getJadeLeadingCases on up to 2 distinct Acts (preserving parallel_citations & catchwords)
      const seenLeadingActs = new Set<string>();
      for (const st of statutoryTargets) {
        if (seenLeadingActs.size >= 2) break;
        const actKey = `${st.act.toLowerCase()}|${st.jurisdiction}`;
        if (seenLeadingActs.has(actKey)) continue;
        seenLeadingActs.add(actKey);
        preRetrievalTasks.push(
          auslawClient
            .getJadeLeadingCases({
              legislation: st.act,
              ...(st.section ? { section: st.section } : {}),
              jurisdiction: st.jurisdiction,
              limit: 6,
            })
            .then((res) => {
              if (!res.ok || !res.data) return [];
              const rawArr =
                (Array.isArray(res.data.results) ? res.data.results : null) ||
                (Array.isArray(res.data.cases) ? res.data.cases : null) ||
                (Array.isArray(res.data.leading_cases) ? res.data.leading_cases : []);
              return rawArr
                .map((item): PreRetrievalLead | null => {
                  const rec = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
                  const articleId = rec.article_id ?? rec.jade_article_id;
                  const url =
                    (typeof rec.url === 'string' && rec.url) ||
                    (typeof rec.canonical_url === 'string' && rec.canonical_url) ||
                    (articleId ? `https://jade.io/article/${String(articleId)}` : '');
                  const title =
                    (typeof rec.title === 'string' && rec.title) ||
                    (typeof rec.case_name === 'string' && rec.case_name) ||
                    (typeof rec.caseName === 'string' && rec.caseName) ||
                    '';
                  if (!url || !title) return null;
                  const parallelCitations = Array.isArray(rec.parallel_citations)
                    ? rec.parallel_citations.filter((x): x is string => typeof x === 'string' && Boolean(x.trim()))
                    : [];
                  const reportedCitation =
                    typeof rec.reported_citation === 'string'
                      ? rec.reported_citation
                      : typeof rec.reportedCitation === 'string'
                        ? rec.reportedCitation
                        : undefined;
                  if (reportedCitation && !parallelCitations.includes(reportedCitation)) {
                    parallelCitations.push(reportedCitation);
                  }
                  const catchwords =
                    typeof rec.catchwords === 'string'
                      ? rec.catchwords.trim()
                      : Array.isArray(rec.catchwords)
                        ? rec.catchwords
                            .filter((x): x is string => typeof x === 'string' && Boolean(x.trim()))
                            .join('; ')
                        : undefined;
                  return {
                    title,
                    neutralCitation:
                      typeof rec.neutralCitation === 'string'
                        ? rec.neutralCitation
                        : typeof rec.neutral_citation === 'string'
                          ? rec.neutral_citation
                          : typeof rec.citation === 'string'
                            ? rec.citation
                            : undefined,
                    ...(parallelCitations.length > 0 ? { parallelCitations } : {}),
                    ...(catchwords ? { catchwords } : {}),
                    court: typeof rec.court === 'string' ? rec.court : undefined,
                    jurisdiction: typeof rec.jurisdiction === 'string' ? rec.jurisdiction : st.jurisdiction,
                    url,
                    source: 'jade.io',
                  };
                })
                .filter((v): v is PreRetrievalLead => v !== null);
            })
            .catch(() => [])
        );
      }

      // Resolve up to 4 explicit case leads (Party A v Party B) from evidence / factSummary via validateCitation(lead, true)
      const caseLeadText = [evidenceText, factSummary].filter(Boolean).join(' ');
      const caseLeadMatches =
        caseLeadText.match(
          /\b[A-Z][A-Za-z0-9'&.-]+(?:\s+(?:Pty|Ltd|Limited|Inc|Corp|Holdings|Group|of|the|and|for|[A-Z][A-Za-z0-9'&.-]+)){0,4}\s+v\.?\s+[A-Z][A-Za-z0-9'&.-]+(?:\s+(?:Pty|Ltd|Limited|Inc|Corp|Holdings|Group|of|the|and|for|[A-Z][A-Za-z0-9'&.-]+)){0,4}(?:\s+(?:\[\d{4}\]\s+[A-Za-z]{2,10}\s+\d{1,5}|\(\d{4}\)\s+\d{1,4}\s+[A-Za-z]{2,8}\s+\d{1,5}))?/g
        ) || [];
      const seenCaseLeads = new Set<string>();
      for (const rawLead of caseLeadMatches) {
        if (seenCaseLeads.size >= 4) break;
        const cleanLead = rawLead.replace(/\s+/g, ' ').trim();
        const leadKey = cleanLead.toLowerCase();
        if (cleanLead.length < 7 || seenCaseLeads.has(leadKey)) continue;
        seenCaseLeads.add(leadKey);
        preRetrievalTasks.push(
          auslawClient
            .validateCitation(cleanLead, true)
            .then((valRes) => {
              const d = valRes.data;
              if (!valRes.ok || !d) return [];
              const okFlag =
                d.valid === true || d.verified === true || d.exists === true || d.ok === true;
              const url =
                (typeof d.canonical_url === 'string' && d.canonical_url) ||
                (typeof d.public_mnc_url === 'string' && d.public_mnc_url) ||
                (typeof d.url === 'string' && d.url) ||
                (d.jade_article_id || d.article_id
                  ? `https://jade.io/article/${String(d.jade_article_id ?? d.article_id)}`
                  : '');
              if (!okFlag || !url) return [];
              const title =
                (typeof d.case_name === 'string' && d.case_name) ||
                (typeof d.caseName === 'string' && d.caseName) ||
                cleanLead;
              return [
                {
                  title,
                  neutralCitation:
                    typeof d.normalized === 'string'
                      ? d.normalized
                      : typeof d.citation === 'string'
                        ? d.citation
                        : undefined,
                  court: typeof d.court === 'string' ? d.court : undefined,
                  jurisdiction: jurisdictionCode,
                  url,
                  source: 'jade.io',
                },
              ];
            })
            .catch(() => [])
        );
      }

      // Run 2-4 focused 3-5-word per-doctrine searchCases calls (limit: 5, federate_austlii: false, includeJade: true)
      const doctrinalSearchQueries = buildFocusedDoctrinalSearchQueries(
        question,
        factSummary,
        claimType
      );
      const doctrinalTasks: Array<Promise<PreRetrievalLead[]>> = doctrinalSearchQueries.map((q) =>
        auslawClient
          .searchCases({
            query: q,
            jurisdiction: jurisdictionCode,
            limit: 5,
            sortBy: 'relevance',
            includeJade: true,
            federate_austlii: false,
          })
          .then((searchRes) => {
            if (!searchRes.ok || !searchRes.data || !Array.isArray(searchRes.data.results)) {
              return [];
            }
            return searchRes.data.results
              .slice(0, 5)
              .filter((item) => Boolean(item.url))
              .map((item) => ({
                title: item.title,
                neutralCitation: item.neutralCitation,
                court: item.court,
                jurisdiction: item.jurisdiction,
                url: item.url,
                source: item.source,
              }));
          })
          .catch(() => [])
      );

      const [nonDoctrinalResults, doctrinalResults] = await Promise.all([
        Promise.all(preRetrievalTasks),
        Promise.all(doctrinalTasks),
      ]);
      const filteredNonDoctrinal = nonDoctrinalResults.map((group) =>
        group.filter((lead) => isValidPreRetrievalLead(lead))
      );
      const filteredDoctrinal = doctrinalResults.map((group) =>
        group.filter((lead) => isValidPreRetrievalLead(lead))
      );
      const mergedLeads = mergePreRetrievalLeadGroups(filteredNonDoctrinal, filteredDoctrinal, 32, 4);
      const lines: string[] = [];
      let sourceIdx = 0;
      for (const item of mergedLeads) {
        let domain = 'jade.io';
        try {
          domain = new URL(item.url).hostname.replace(/^www\./, '');
        } catch {
          domain = item.source || 'jade.io';
        }
        const parallelSuffix =
          item.parallelCitations && item.parallelCitations.length > 0
            ? ` [${item.parallelCitations.join('; ')}]`
            : '';
        auslawRetrievedSources.push({
          index: sourceIdx++,
          title: `${item.title}${item.neutralCitation ? ` ${item.neutralCitation}` : ''}${parallelSuffix}`.trim(),
          uri: item.url,
          domain,
          filterStatus: 'allowed',
          supportCount: 1,
        });
        const catchwordsSuffix = item.catchwords ? ` | catchwords: ${item.catchwords}` : '';
        const excerptSuffix = item.excerpt ? ` | excerpt: ${item.excerpt}` : '';
        lines.push(
          `- ${item.title} ${item.neutralCitation || ''}${parallelSuffix} (${item.court || item.jurisdiction || 'AU'}) — ${item.url}${catchwordsSuffix}${excerptSuffix}`.trim()
        );
      }
      if (lines.length > 0) {
        auslawEvidenceNote = `Supplementary local AusLaw :9025 citator leads (you MUST still execute googleSearch queries on the allowed official domains to ground and verify doctrinal claims):\n${lines.join('\n')}`;
      }
    }
  }

  const promptSections = buildLegalDiscoveryPromptSections({
    question,
    claimType,
    jurisdictionCode,
    jurisdictionDisplay,
    applicableJurisdictions,
    jurisdictionProfile: params.jurisdictionProfile,
    asAtDate,
    factSummary,
    auslawEvidenceNote,
  });

  const allowedDomains = Array.isArray(params.allowedDomains)
    ? params.allowedDomains.map(String).filter(Boolean)
    : [];
  const blockedDomains = Array.isArray(params.blockedDomains)
    ? params.blockedDomains.map(String).filter(Boolean)
    : LEGAL_DISCOVERY_DEFAULT_BLOCKED_DOMAINS;

  const envExtractionModelRaw = (process.env.GROUNDING_LAB_EXTRACTION_MODEL || '').trim();
  const validEnvExtractionModel = VALID_ANALYSIS_MODELS.includes(
    envExtractionModelRaw as AnalysisModelId
  )
    ? (envExtractionModelRaw as AnalysisModelId)
    : undefined;

  const config = mergeSearchRunConfig({
    toolName: 'discover_legal_terms',
    toolDescription:
      'Australian common law, equity, and statutory legal discovery server running grounded fan-out search + hybrid AusLaw :9025 retrieval + Stages 2A-2D + deterministic citator enrichment and fail-closed quarantine.',
    prompt: promptSections.join('\n\n'),
    variables: {},
    systemInstruction:
      'You are an Australian common law, equity, and statutory legal research specialist. Ground every statute, section, neutral/reported AGLC4 citation, legal element, precedent lineage entry, divergence, equitable bar, remedy, and limitation period strictly in retrieved authoritative sources. Prefer official Australian court/legislation portals (.gov.au, hcourt.gov.au, fedcourt.gov.au, caselaw.nsw.gov.au, jade.io) and official UK/NZ portals (bailii.org, supremecourt.uk, caselaw.nationalarchives.gov.uk, nzlii.org) for foundational persuasive equity/common-law authorities. NEVER fabricate or validate non-existent cases or Acts; flag unverified or fictitious citations in coverageGaps[] and commentary[] only.',
    model: params.model || 'gemini-3.1-flash-lite',
    extractionModel:
      params.extractionModel ||
      validEnvExtractionModel ||
      (params.model && params.model !== 'deep-research-preview-04-2026'
        ? (params.model as AnalysisModelId)
        : 'gemini-3.1-flash-lite'),
    auditingModel:
      params.auditingModel ||
      (params.model && params.model !== 'deep-research-preview-04-2026'
        ? (params.model as AnalysisModelId)
        : 'gemini-3.1-flash-lite'),
    stages: {
      structuredExtraction: true,
      epistemicAudit: true,
      terminologyDiscovery: true,
      followUpGeneration: true,
    },
    searchDepth,
    schemaStrategy: 'two-stage',
    enableGoogleSearch: true,
    enableUrlContext: false,
    seedUrls: [],
    thinkingLevel: params.thinkingLevel || 'auto',
    recencyWindow: params.recencyWindow || 'any',
    allowedDomains,
    blockedDomains,
    strictDomains: params.strictDomains ?? true,
    strictCitations: true,
    rubricCriteria: [
      'Every cause of action and equitable interest must specify Australian ELM-### elements, burden of proof, standard of proof (including Briginshaw / Evidence Act s 140(2) for fraud/dishonesty), and verified authorities directly supporting that specific element doctrine (no cross-doctrine padding).',
      'Flag explicit Australia-vs-overseas and interstate/territory divergences relevant to the facts across the 9 Australian jurisdictions rather than presenting overseas law as binding.',
      'Never include fabricated or unverified citations in leadingAuthorities, precedentLineage, or element verifiedAuthorities.',
      'Do not rely on blocked or low-authority crowd-sourced websites.',
    ],
    responseSchema: buildLegalDiscoveryResponseSchema(factSummary),
  });

  const run = await executeGroundedSearch(config, {
    titleOverride: `[Legal Discovery] ${question.slice(0, 58)}`,
  });

  // Merge verified AusLaw :9025 sources into run.sources (deduplicated by URI)
  if (auslawRetrievedSources.length > 0) {
    const existingUris = new Set(run.sources.map((s) => s.uri));
    let nextIdx = run.sources.length;
    for (const src of auslawRetrievedSources) {
      if (!existingUris.has(src.uri)) {
        existingUris.add(src.uri);
        run.sources.push({ ...src, index: nextIdx++ });
      }
    }
    if (run.groundingIntegrity?.status === 'grounding_failed' && run.sources.length > 0) {
      run.groundingIntegrity.sourcesRetrieved = run.sources.length;
    }
    run.llmEnvelope.sources = run.sources.map((s) => ({
      id: s.index,
      title: s.title,
      domain: s.domain,
      url: s.uri,
      filterStatus: s.filterStatus,
    }));
  }

  // Strict Fail-Closed Gate: If retrieval failed (0 grounded sources and no AusLaw sources), return structuredData: null & empty discovery with diagnostic coverageGaps[].
  const nonBlockedSources = (run.sources || []).filter((s) => s.filterStatus !== 'blocked');
  if (
    run.groundingIntegrity?.status === 'grounding_failed' ||
    (nonBlockedSources.length === 0 && auslawRetrievedSources.length === 0)
  ) {
    if (run.groundingIntegrity) {
      run.groundingIntegrity.status = 'grounding_failed';
    }
    run.structuredOutput = null;
    run.llmEnvelope.groundingStatus = 'grounding_failed';
    run.llmEnvelope.structuredData = null;

    const failGaps = normalizeStringArray([
      ...(run.epistemic?.coverageGaps || []),
      run.groundingIntegrity?.failureReason ||
        '[grounding_failed] Strict retrieval returned 0 grounded primary/authoritative sources. Fail-closed: skipping doctrinal extraction.',
    ]);
    const failDiscovery = buildEmptyFailClosedDiscoveryPayload({
      jurisdictionCode,
      applicableJurisdictions,
      claimType,
      asAtDate,
      coverageGaps: failGaps,
      auslawAdapterStatus: {
        enabled: shouldUseAuslaw,
        requestedExplicitly: explicitEnableAuslaw,
        reachable: auslawReachable,
        baseUrl: auslawClient?.baseUrl,
        casesFound: 0,
        citationsChecked: 0,
        citationsVerified: 0,
        citationsQuarantined: 0,
        sectionsVerifiedAsAt: 0,
        ...(auslawHealthError ? { error: auslawHealthError } : {}),
      },
    });
    return { discovery: failDiscovery, run };
  }

  // Re-run server-side AGLC4 citation resolution across both Stage 1 & Stage 2 outputs + merged AusLaw sources
  const resolveCitationsForDiscovery = () => {
    const citationTexts = [
      run.groundedAnswerText,
      ...collectCitationEligibleStrings(run.structuredOutput),
    ].filter(Boolean);
    run.resolvedCitations = extractUniqueResolvedAglc4Citations(
      citationTexts,
      run.sources.map((s) => ({
        index: s.index,
        title: s.title,
        domain: s.domain,
        uri: s.uri,
        filterStatus: s.filterStatus,
      }))
    );
    run.llmEnvelope.resolvedCitations = run.resolvedCitations;
  };

  resolveCitationsForDiscovery();

  let normalizedDiscovery = normalizeLegalDiscoveryPayload(run.structuredOutput, run, {
    jurisdictionCode,
    applicableJurisdictions,
    fallbackJurisdiction: jurisdictionDisplay,
    claimType,
    asAtDate,
  });

  const needsCompletenessRetry =
    nonBlockedSources.length > 0 &&
    (((claimType === 'statutory' || claimType === 'common_law') &&
      normalizedDiscovery.causesOfAction.length === 0) ||
      (claimType === 'equity' &&
        normalizedDiscovery.causesOfAction.length === 0 &&
        normalizedDiscovery.equitableInterests.length === 0));

  if (needsCompletenessRetry) {
    const retryModel: AnalysisModelId =
      config.extractionModel ||
      (config.model !== 'deep-research-preview-04-2026'
        ? (config.model as AnalysisModelId)
        : 'gemini-3.1-flash-lite');
    const retryRes = await runStructuredExtractionStage({
      config,
      model: retryModel,
      resolvedPrompt: run.resolvedPrompt || config.prompt,
      groundedAnswerText: run.groundedAnswerText,
      sources: run.sources,
      executedQueriesCount: (run.executedQueries || []).length,
      extraDirective:
        'Ensure causesOfAction[] / equitableInterests[] are fully populated from the grounded evidence with concise, valid JSON and bare statutory section tokens.',
      stageLabel: 'Stage 2A — Structured Extraction (Completeness Retry)',
    });
    run.structuredOutput = retryRes.structuredOutput;
    run.llmEnvelope.structuredData = retryRes.structuredOutput;
    if (Array.isArray(run.rawApiCalls)) {
      run.rawApiCalls.push(...retryRes.rawApiCalls);
    }
    if (Array.isArray(run.stageMetrics)) {
      run.stageMetrics.push(retryRes.metric);
      run.llmEnvelope.stageMetrics = run.stageMetrics;
    }
    resolveCitationsForDiscovery();
    normalizedDiscovery = normalizeLegalDiscoveryPayload(run.structuredOutput, run, {
      jurisdictionCode,
      applicableJurisdictions,
      fallbackJurisdiction: jurisdictionDisplay,
      claimType,
      asAtDate,
    });
  }

  // Deterministic post-extraction `:9025` citator verification + fail-closed citation quarantine
  const { payload: verifiedDiscovery } = await enrichAndQuarantineWithAuslaw({
    payload: normalizedDiscovery,
    targetJurisdiction: jurisdictionCode,
    resolvedCitations: run.resolvedCitations || [],
    sources: run.sources || [],
    auslawClient,
    auslawReachable,
    requestedExplicitly: explicitEnableAuslaw,
    asAtDate,
    casesFoundFromRetrieval: auslawRetrievedSources.length,
  });

  // Attach resolvedCitations inside discovery (structuredData) as well as top-level envelope
  verifiedDiscovery.resolvedCitations =
    verifiedDiscovery.resolvedCitations || run.resolvedCitations || [];

  // Deterministic post-quarantine prose & resolvedCitations sanitizer
  const sanitizedDiscovery = sanitizeQuarantinedAuthoritiesFromPayload(
    verifiedDiscovery,
    run.epistemic
  );
  if (sanitizedDiscovery.resolvedCitations) {
    run.resolvedCitations = sanitizedDiscovery.resolvedCitations;
    run.llmEnvelope.resolvedCitations = sanitizedDiscovery.resolvedCitations;
  }

  // Recalibrate epistemic confidence after quarantine
  if ((sanitizedDiscovery.quarantinedCitations || []).length > 0 && run.epistemic) {
    if (run.epistemic.confidence === 'high') {
      run.epistemic.confidence = 'medium';
    }
    if (run.llmEnvelope?.epistemic) {
      run.llmEnvelope.epistemic.confidence = run.epistemic.confidence;
      run.llmEnvelope.epistemic.confidenceRationale = run.epistemic.confidenceRationale;
      if (run.llmEnvelope.epistemic.dataFreshness && run.epistemic.dataFreshness) {
        run.llmEnvelope.epistemic.dataFreshness.summary = run.epistemic.dataFreshness.summary;
      }
    }
  }

  // Sync quarantined/enriched payload back onto run.structuredOutput & llmEnvelope.structuredData
  run.structuredOutput = sanitizedDiscovery;
  run.llmEnvelope.structuredData = sanitizedDiscovery;
  if (sanitizedDiscovery.coverageGaps.length > 0) {
    run.epistemic.coverageGaps = normalizeStringArray([
      ...(run.epistemic.coverageGaps || []),
      ...sanitizedDiscovery.coverageGaps,
    ]);
    run.llmEnvelope.epistemic.coverageGaps = run.epistemic.coverageGaps;
  }

  return { discovery: sanitizedDiscovery, run };
}
