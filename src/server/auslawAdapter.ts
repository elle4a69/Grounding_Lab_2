import type { AustralianJurisdictionCode } from '../types/search.ts';

/**
 * Exact verified OpenAPI 3.1.0 routes for local AusLaw Legislation & Case Law API v1.2.0 (:9025).
 * Do NOT invent or guess alternate paths.
 */
export const VERIFIED_AUSLAW_9025_ROUTES = {
  health: '/health',
  casesSearch: '/api/cases/search',
  jadeCase: '/api/jade/case/{article_id}',
  jadeSearchAdvanced: '/api/jade/search/advanced',
  jadeLeadingCases: '/api/jade/leading-cases',
  jadeCoCitation: '/api/jade/co-citation',
  citationsValidate: '/api/citations/validate',
  citationsSearch: '/api/citations/search',
  citationsCitingCases: '/api/citations/citing-cases',
  citationsFormat: '/api/citations/format',
  citationsPinpoint: '/api/citations/pinpoint',
  fetchExcerpt: '/api/fetch/excerpt',
  legislationSection: '/api/legislation/section',
  extractSections: '/v1/extract-sections',
  corpusSearch: '/api/corpus/search',
  corpusDocument: '/api/corpus/documents/{document_id}',
  secondarySearch: '/api/secondary/search',
  corpusSecondarySearch: '/api/corpus/secondary/search',
  researchV2Execute: '/api/research/v2/execute',
} as const;

export interface AuslawClientConfig {
  baseUrl: string;
  apiKey?: string;
  timeoutMs: number;
}

export interface AuslawHealthResult {
  ok: boolean;
  configured: boolean;
  reachable: boolean;
  baseUrl: string | null;
  statusCode?: number;
  latencyMs?: number;
  details?: Record<string, unknown>;
  error?: string;
}

export interface AuslawCaseSearchItem {
  title: string;
  url: string;
  neutralCitation?: string;
  jurisdiction?: string;
  court?: string;
  authority_score?: number;
  score?: number;
  source?: string;
  article_id?: string;
}

export interface AuslawCaseSearchResponse {
  ok: boolean;
  count: number;
  results: AuslawCaseSearchItem[];
}

export interface AuslawJadeCaseResponse {
  ok: boolean;
  article_id?: string | number;
  case_name?: string;
  mnc?: string;
  neutralCitation?: string;
  parallel_citations?: string[];
  aglc4_citation?: string;
  jurisdiction?: string;
  court?: string | { code?: string; name?: string; level?: string };
  coram?: string | string[];
  decision_date?: string;
  catchwords?: string | string[];
  orders?: string;
  legislation_considered?: unknown[];
  casetrace?: unknown;
  url?: string;
  canonical_url?: string;
  public_mnc_url?: string;
  paragraphs?: Array<{ number?: string | number; text?: string } | string>;
  authority_currency?: string | Record<string, unknown>;
}

export interface AuslawCitationValidationResponse {
  ok?: boolean;
  valid?: boolean;
  verified?: boolean;
  exists?: boolean;
  citation?: string;
  normalized?: string;
  case_name?: string;
  caseName?: string;
  court?: string;
  url?: string;
  canonical_url?: string;
  public_mnc_url?: string;
  article_id?: string | number;
  jade_article_id?: string | number;
  treatment?: string;
  authority_currency?: string;
  raw?: Record<string, unknown>;
}

export interface AuslawCitingCasesResponse {
  ok?: boolean;
  count?: number;
  results?: Array<{
    title?: string;
    caseName?: string;
    case_name?: string;
    citation?: string;
    neutralCitation?: string;
    treatment?: string;
    judicial_treatment?: string;
    signal?: string;
    url?: string;
    court?: string;
  }>;
  citing_cases?: Array<Record<string, unknown>>;
}

export interface AuslawExcerptResponse {
  ok?: boolean;
  url?: string;
  paragraph?: number | string;
  excerpt?: string;
  text?: string;
  paragraphs?: Array<{ number?: string | number; text?: string } | string>;
}

export interface AuslawExtractSectionsResponse {
  ok?: boolean;
  jurisdiction?: string;
  title?: string;
  as_at?: string;
  sections?: Array<{
    section?: string;
    heading?: string;
    text?: string;
    url?: string;
    found?: boolean;
  }>;
  raw?: Record<string, unknown>;
}

const DEFAULT_AUSLAW_TIMEOUT_MS = 60_000;

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '[::1]';
}

function isBlockedMetadataOrPrivateIp(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  // Always block cloud metadata and link-local addresses
  if (lower === '169.254.169.254' || lower === 'metadata.google.internal') return true;
  if (/^169\.254\./.test(lower)) return true;
  if (/^0\./.test(lower)) return true;
  return false;
}

/**
 * Resolves the AusLaw :9025 adapter configuration from environment variables.
 * Uses AUSLAW_API_BASE_URL (or falls back to CUSTOM_LEGAL_API_BASE_URL when pointing at a local AusLaw instance).
 * Loopback (127.0.0.1 / localhost) is explicitly permitted for local :9025 integration.
 */
export function resolveAuslawConfig(overrideBaseUrl?: string): AuslawClientConfig | null {
  const rawUrl = (overrideBaseUrl || process.env.AUSLAW_API_BASE_URL || '').trim();
  if (!rawUrl) return null;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  if (isBlockedMetadataOrPrivateIp(parsed.hostname)) {
    return null;
  }

  const allowLoopback =
    process.env.ALLOW_LOCAL_CUSTOM_API?.trim().toLowerCase() !== 'false';
  if (isLoopbackHost(parsed.hostname) && !allowLoopback) {
    return null;
  }

  const parsedTimeout = Number(
    process.env.AUSLAW_API_TIMEOUT_MS || process.env.CUSTOM_LEGAL_API_TIMEOUT_MS || DEFAULT_AUSLAW_TIMEOUT_MS
  );
  const timeoutMs = Number.isFinite(parsedTimeout)
    ? Math.max(1500, Math.min(120_000, Math.floor(parsedTimeout)))
    : DEFAULT_AUSLAW_TIMEOUT_MS;

  const apiKey = (process.env.AUSLAW_API_KEY || '').trim() || undefined;
  return {
    baseUrl: rawUrl.replace(/\/+$/, ''),
    apiKey,
    timeoutMs,
  };
}

export function isAuslawAdapterConfigured(): boolean {
  return Boolean(resolveAuslawConfig());
}

const AUSLAW_HEALTH_CACHE_TTL_MS = 10_000;
const inFlightHealthChecks = new Map<string, Promise<AuslawHealthResult>>();
const positiveHealthCache = new Map<string, { expiresAt: number; result: AuslawHealthResult }>();

export class AuslawApiClient {
  private readonly config: AuslawClientConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(config: AuslawClientConfig, fetchImpl: typeof fetch = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  get baseUrl(): string {
    return this.config.baseUrl;
  }

  private buildHeaders(hasBody: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (hasBody) {
      headers['Content-Type'] = 'application/json';
    }
    if (this.config.apiKey) {
      headers['X-API-Key'] = this.config.apiKey;
      headers['Authorization'] = `Bearer ${this.config.apiKey}`;
    }
    return headers;
  }

  private async requestJson<T>(
    method: 'GET' | 'POST',
    pathWithQuery: string,
    body?: Record<string, unknown>,
    timeoutOverrideMs?: number
  ): Promise<{ ok: boolean; status: number; data?: T; error?: string; latencyMs: number }> {
    const started = Date.now();
    const controller = new AbortController();
    const timeoutMs = timeoutOverrideMs ?? this.config.timeoutMs;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const url = `${this.config.baseUrl}${pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`}`;
      const res = await this.fetchImpl(url, {
        method,
        headers: this.buildHeaders(method === 'POST'),
        body: method === 'POST' ? JSON.stringify(body || {}) : undefined,
        signal: controller.signal,
      });
      const latencyMs = Date.now() - started;
      const rawText = await res.text();
      let parsed: unknown = undefined;
      try {
        parsed = rawText ? JSON.parse(rawText) : undefined;
      } catch {
        parsed = { rawText: rawText.slice(0, 600) };
      }

      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          data: parsed as T,
          error: `HTTP ${res.status} from ${pathWithQuery}`,
          latencyMs,
        };
      }
      return {
        ok: true,
        status: res.status,
        data: parsed as T,
        latencyMs,
      };
    } catch (err: unknown) {
      const latencyMs = Date.now() - started;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      return {
        ok: false,
        status: 0,
        error: isAbort
          ? `Timeout after ${timeoutMs}ms calling ${pathWithQuery}`
          : err instanceof Error
            ? err.message
            : 'Network error calling AusLaw API',
        latencyMs,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  // 1. GET /health
  async health(timeoutMs = 8000): Promise<AuslawHealthResult> {
    const useSharedCache = this.fetchImpl === fetch;
    const cacheKey = this.config.baseUrl;

    if (useSharedCache) {
      const cached = positiveHealthCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.result;
      }
      const inFlight = inFlightHealthChecks.get(cacheKey);
      if (inFlight) {
        return inFlight;
      }
    }

    const runCheck = async (): Promise<AuslawHealthResult> => {
      const res = await this.requestJson<Record<string, unknown>>(
        'GET',
        VERIFIED_AUSLAW_9025_ROUTES.health,
        undefined,
        timeoutMs
      );
      const result: AuslawHealthResult = {
        ok: res.ok,
        configured: true,
        reachable: res.ok,
        baseUrl: this.config.baseUrl,
        statusCode: res.status || undefined,
        latencyMs: res.latencyMs,
        details: res.data,
        error: res.error,
      };
      if (useSharedCache && result.ok) {
        positiveHealthCache.set(cacheKey, {
          expiresAt: Date.now() + AUSLAW_HEALTH_CACHE_TTL_MS,
          result,
        });
      }
      return result;
    };

    if (!useSharedCache) {
      return runCheck();
    }

    const promise = runCheck().finally(() => {
      inFlightHealthChecks.delete(cacheKey);
    });
    inFlightHealthChecks.set(cacheKey, promise);
    return promise;
  }

  // 2. POST /api/cases/search
  async searchCases(params: {
    query: string;
    jurisdiction?: AustralianJurisdictionCode | string;
    limit?: number;
    sortBy?: string;
    includeJade?: boolean;
    federate_austlii?: boolean;
  }) {
    return this.requestJson<AuslawCaseSearchResponse>('POST', VERIFIED_AUSLAW_9025_ROUTES.casesSearch, {
      query: params.query,
      jurisdiction: params.jurisdiction || 'cth',
      limit: params.limit ?? 10,
      sortBy: params.sortBy || 'relevance',
      includeJade: params.includeJade ?? true,
      federate_austlii: params.federate_austlii ?? true,
    });
  }

  // 3. GET /api/jade/case/{article_id}?start_paragraph=1&max_paragraphs=100
  async getJadeCase(articleId: string | number, startParagraph = 1, maxParagraphs = 100) {
    const qs = new URLSearchParams({
      start_paragraph: String(startParagraph),
      max_paragraphs: String(maxParagraphs),
    });
    const safeId = encodeURIComponent(String(articleId));
    return this.requestJson<AuslawJadeCaseResponse>('GET', `/api/jade/case/${safeId}?${qs.toString()}`);
  }

  // 4. GET /api/jade/search/advanced
  async searchJadeAdvanced(params: {
    query?: string;
    court?: string;
    catchwords?: string;
    coram?: string;
    date_from?: string;
    date_to?: string;
    limit?: number;
  }) {
    const qs = new URLSearchParams();
    if (params.query) qs.set('query', params.query);
    if (params.court) qs.set('court', params.court);
    if (params.catchwords) qs.set('catchwords', params.catchwords);
    if (params.coram) qs.set('coram', params.coram);
    if (params.date_from) qs.set('date_from', params.date_from);
    if (params.date_to) qs.set('date_to', params.date_to);
    if (params.limit) qs.set('limit', String(params.limit));
    return this.requestJson<Record<string, unknown>>(
      'GET',
      `${VERIFIED_AUSLAW_9025_ROUTES.jadeSearchAdvanced}?${qs.toString()}`
    );
  }

  // 5. POST /api/jade/leading-cases
  async getJadeLeadingCases(params: {
    legislation: string;
    section?: string;
    limit?: number;
    court?: string;
    jurisdiction?: string;
  }) {
    return this.requestJson<Record<string, unknown>>('POST', VERIFIED_AUSLAW_9025_ROUTES.jadeLeadingCases, {
      legislation: params.legislation,
      ...(params.section ? { section: params.section } : {}),
      limit: params.limit ?? 10,
      ...(params.court ? { court: params.court } : {}),
      ...(params.jurisdiction ? { jurisdiction: params.jurisdiction } : {}),
    });
  }

  // 6. GET /api/jade/co-citation?citationA=&citationB=
  async getJadeCoCitation(citationA: string, citationB: string) {
    const qs = new URLSearchParams({ citationA, citationB });
    return this.requestJson<Record<string, unknown>>(
      'GET',
      `${VERIFIED_AUSLAW_9025_ROUTES.jadeCoCitation}?${qs.toString()}`
    );
  }

  // 7. GET /api/citations/validate?citation=<cit>&jade_only=false
  async validateCitation(citation: string, jadeOnly = false) {
    const qs = new URLSearchParams({
      citation,
      jade_only: String(jadeOnly),
    });
    return this.requestJson<AuslawCitationValidationResponse>(
      'GET',
      `${VERIFIED_AUSLAW_9025_ROUTES.citationsValidate}?${qs.toString()}`
    );
  }

  // 8. GET /api/citations/search?citation=<cit>
  async searchCitation(citation: string) {
    const qs = new URLSearchParams({ citation });
    return this.requestJson<Record<string, unknown>>(
      'GET',
      `${VERIFIED_AUSLAW_9025_ROUTES.citationsSearch}?${qs.toString()}`
    );
  }

  // 9. GET /api/citations/citing-cases?caseName=<name>&limit=20&offset=0
  async getCitingCases(caseName: string, limit = 20, offset = 0) {
    const qs = new URLSearchParams({
      caseName,
      limit: String(limit),
      offset: String(offset),
    });
    return this.requestJson<AuslawCitingCasesResponse>(
      'GET',
      `${VERIFIED_AUSLAW_9025_ROUTES.citationsCitingCases}?${qs.toString()}`
    );
  }

  // 10a. POST /api/citations/format
  async formatCitation(payload: Record<string, unknown>) {
    return this.requestJson<Record<string, unknown>>('POST', VERIFIED_AUSLAW_9025_ROUTES.citationsFormat, payload);
  }

  // 10b. POST /api/citations/pinpoint
  async pinpointCitation(payload: Record<string, unknown>) {
    return this.requestJson<Record<string, unknown>>('POST', VERIFIED_AUSLAW_9025_ROUTES.citationsPinpoint, payload);
  }

  // 11. POST /api/fetch/excerpt
  async fetchExcerpt(params: { url: string; paragraph: number | string; window?: number }) {
    return this.requestJson<AuslawExcerptResponse>('POST', VERIFIED_AUSLAW_9025_ROUTES.fetchExcerpt, {
      url: params.url,
      paragraph: params.paragraph,
      window: params.window ?? 2,
    });
  }

  // 12. POST /api/legislation/section
  async getLegislationSection(params: {
    act: string;
    as_at?: string;
    section?: string;
    schedule?: string;
    proposition?: string;
    jurisdiction?: string;
    url?: string;
  }) {
    return this.requestJson<Record<string, unknown>>(
      'POST',
      VERIFIED_AUSLAW_9025_ROUTES.legislationSection,
      params as Record<string, unknown>
    );
  }

  // 13. POST /v1/extract-sections
  async extractSections(params: {
    jurisdiction: string;
    title: string;
    as_at?: string;
    sections: string[];
    schedule?: string;
    proposition?: string;
    document_type?: string;
  }) {
    const inferredDocType = /\b(regulations?|rules)\b/i.test(params.title) ? 'regulation' : 'act';
    const normalizedSections = params.sections
      .map((s) =>
        s
          .trim()
          .replace(/^(?:ss?|sections?|regs?|regulations?|cls?|clauses?)\.?\s+/i, '')
          .trim()
      )
      .filter(Boolean);
    return this.requestJson<AuslawExtractSectionsResponse>('POST', VERIFIED_AUSLAW_9025_ROUTES.extractSections, {
      jurisdiction: params.jurisdiction,
      title: params.title,
      as_at: params.as_at || new Date().toISOString().slice(0, 10),
      allow_current_fallback: !params.as_at,
      sections: normalizedSections,
      ...(params.schedule ? { schedule: params.schedule } : {}),
      ...(params.proposition ? { proposition: params.proposition } : {}),
      document_type:
        params.document_type && params.document_type !== 'legislation'
          ? params.document_type
          : inferredDocType,
    });
  }

  // 14a. POST /api/corpus/search
  async searchCorpus(payload: Record<string, unknown>) {
    return this.requestJson<Record<string, unknown>>('POST', VERIFIED_AUSLAW_9025_ROUTES.corpusSearch, payload);
  }

  // 14b. GET /api/corpus/documents/{document_id}
  async getCorpusDocument(documentId: string) {
    const safeId = encodeURIComponent(documentId);
    return this.requestJson<Record<string, unknown>>('GET', `/api/corpus/documents/${safeId}`);
  }

  // 15a. POST /api/secondary/search
  async searchSecondary(payload: Record<string, unknown>) {
    return this.requestJson<Record<string, unknown>>('POST', VERIFIED_AUSLAW_9025_ROUTES.secondarySearch, payload);
  }

  // 15b. POST /api/corpus/secondary/search
  async searchCorpusSecondary(payload: Record<string, unknown>) {
    return this.requestJson<Record<string, unknown>>(
      'POST',
      VERIFIED_AUSLAW_9025_ROUTES.corpusSecondarySearch,
      payload
    );
  }

  // 16. POST /api/research/v2/execute
  async executeResearchV2(params: {
    query: string;
    jurisdiction?: string;
    jurisdictions?: string[];
    max_searches?: number;
    wall_budget_s?: number;
  }) {
    return this.requestJson<Record<string, unknown>>(
      'POST',
      VERIFIED_AUSLAW_9025_ROUTES.researchV2Execute,
      params as Record<string, unknown>
    );
  }
}

export function createAuslawClient(overrideBaseUrl?: string, fetchImpl?: typeof fetch): AuslawApiClient | null {
  const cfg = resolveAuslawConfig(overrideBaseUrl);
  if (!cfg) return null;
  return new AuslawApiClient(cfg, fetchImpl);
}

export async function checkAuslawHealth(overrideBaseUrl?: string): Promise<AuslawHealthResult> {
  const client = createAuslawClient(overrideBaseUrl);
  if (!client) {
    return {
      ok: false,
      configured: false,
      reachable: false,
      baseUrl: null,
      error: 'AUSLAW_API_BASE_URL is not configured.',
    };
  }
  return client.health();
}
