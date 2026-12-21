import net from 'net';
import { Type, type FunctionDeclaration } from '@google/genai';
import { getGeminiClient, resolveThinkingConfig } from './gemini.ts';
import type {
  CustomApiAdapterConfig,
  CustomApiAuthMode,
  CustomApiServerStatus,
  CustomApiToolDef,
  CustomToolCallTrace,
  RawApiCallEnvelope,
  SearchRunConfig,
} from '../types/search.ts';

const DEFAULT_MAX_PAYLOAD_CHARS = 24_000;
const MIN_MAX_PAYLOAD_CHARS = 4_000;
const MAX_ALLOWED_PAYLOAD_CHARS = 120_000;
const MAX_UPSTREAM_JSON_PARSE_BYTES = 120 * 1024; // 120 KB explicit JSON parse threshold (larger valid JSON is also parsed up to safety cap)
const HARD_UPSTREAM_JSON_SAFETY_BYTES = 2 * 1024 * 1024; // 2 MB safety ceiling to avoid OOM

const DEFAULT_TIMEOUT_MS = 60_000;
const MIN_TIMEOUT_MS = 2_000;
const MIN_SERVER_DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 120_000;

const PRESERVED_IDENTIFIER_KEYS = new Set([
  'id',
  '_id',
  'doc_id',
  'docid',
  'document_id',
  'documentid',
  'article_id',
  'articleid',
  'chunk_id',
  'chunkid',
  'source_id',
  'sourceid',
  'citation',
  'neutral_citation',
  'neutralcitation',
  'citations',
  'mnc',
  'valid',
  'normalized',
  'title',
  'name',
  'case_name',
  'casename',
  'act',
  'act_name',
  'actname',
  'legislation',
  'short_title',
  'shorttitle',
  'section',
  'as_at',
  'provision',
  'paragraph',
  'pinpoint',
  'court',
  'jurisdiction',
  'tribunal',
  'date',
  'decision_date',
  'decisiondate',
  'year',
  'url',
  'uri',
  'href',
  'link',
  'source',
  'source_url',
  'sourceurl',
  'score',
  'rank',
  'relevance',
  'status',
  'ok',
  'error',
  'total',
  'count',
  'total_count',
  'totalcount',
  'page',
  'limit',
  'offset',
  'next_cursor',
  'query',
  'type',
  'kind',
  'category',
]);

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower === '127.0.0.1' ||
    lower.startsWith('127.') ||
    lower === '::1' ||
    lower === '::ffff:127.0.0.1'
  );
}

function isLocalCustomApiAllowed(): boolean {
  const flag = (process.env.ALLOW_LOCAL_CUSTOM_API || '').trim().toLowerCase();
  return flag === 'true' || flag === '1' || flag === 'yes';
}

function isPrivateOrBlockedHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower) return true;

  if (isLoopbackHost(lower)) {
    return !isLocalCustomApiAllowed();
  }

  if (
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === 'metadata.google.internal'
  ) {
    return true;
  }

  const ipVersion = net.isIP(lower);
  if (ipVersion === 4) {
    const parts = lower.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }

  if (ipVersion === 6) {
    if (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80') ||
      lower.startsWith('::ffff:127.') ||
      lower.startsWith('::ffff:10.') ||
      lower.startsWith('::ffff:169.254.') ||
      lower.startsWith('::ffff:192.168.')
    ) {
      return true;
    }
    return false;
  }

  return false;
}

function parseValidatedBaseUrl(): { url: URL | null; error?: string } {
  const raw = (process.env.CUSTOM_LEGAL_API_BASE_URL || '').trim();
  if (!raw) {
    return { url: null };
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { url: null, error: 'CUSTOM_LEGAL_API_BASE_URL must use https:// or http://.' };
    }
    if (isPrivateOrBlockedHost(parsed.hostname)) {
      if (isLoopbackHost(parsed.hostname)) {
        return {
          url: null,
          error:
            'CUSTOM_LEGAL_API_BASE_URL points to localhost/loopback. For local deployments, set ALLOW_LOCAL_CUSTOM_API=true in .env to allow loopback targets (e.g. http://127.0.0.1:9025).',
        };
      }
      return {
        url: null,
        error: 'CUSTOM_LEGAL_API_BASE_URL cannot point to private or link-local addresses.',
      };
    }
    return { url: parsed };
  } catch {
    return { url: null, error: 'CUSTOM_LEGAL_API_BASE_URL is not a valid URL.' };
  }
}

function parseEnvTimeoutMs(raw?: string): number | null {
  if (!raw) return null;
  let cleaned = raw.trim();
  while (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned) return null;

  const lower = cleaned.toLowerCase();
  if (lower.endsWith('ms')) {
    const num = Number(lower.slice(0, -2).trim());
    return Number.isFinite(num) && num > 0 ? num : null;
  }
  if (lower.endsWith('s')) {
    const sec = Number(lower.slice(0, -1).trim());
    return Number.isFinite(sec) && sec > 0 ? sec * 1000 : null;
  }
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) return null;
  // Values <= 300 in an env var are almost certainly specified in seconds (e.g. "30")
  return num <= 300 ? num * 1000 : num;
}

export function resolveCustomApiTimeoutMs(configuredMs?: number): number {
  if (typeof configuredMs === 'number' && Number.isFinite(configuredMs) && configuredMs > 0) {
    return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.round(configuredMs)));
  }

  const parsedEnv = parseEnvTimeoutMs(process.env.CUSTOM_LEGAL_API_TIMEOUT_MS);
  if (parsedEnv !== null && parsedEnv >= MIN_SERVER_DEFAULT_TIMEOUT_MS) {
    return Math.min(MAX_TIMEOUT_MS, Math.round(parsedEnv));
  }

  return DEFAULT_TIMEOUT_MS;
}

export function resolveMaxPayloadChars(configuredChars?: number): number {
  const candidate =
    typeof configuredChars === 'number' && Number.isFinite(configuredChars) && configuredChars > 0
      ? configuredChars
      : DEFAULT_MAX_PAYLOAD_CHARS;
  return Math.max(MIN_MAX_PAYLOAD_CHARS, Math.min(MAX_ALLOWED_PAYLOAD_CHARS, Math.round(candidate)));
}

function normalizeAuthPrefix(headerName: string, envPrefix: string | undefined): string {
  if (envPrefix !== undefined) {
    const trimmed = envPrefix.trim();
    if (!trimmed) return '';
    // Ensure a single space after scheme words like "Bearer" or "Token"
    return `${trimmed} `;
  }
  // Only default to "Bearer " when using Authorization header; raw headers like X-API-Key default to ""
  return headerName.toLowerCase() === 'authorization' ? 'Bearer ' : '';
}

export function normalizeCustomApiKey(raw?: string): string {
  if (!raw) return '';
  let key = raw.trim();
  while (
    key.length >= 2 &&
    ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'")))
  ) {
    key = key.slice(1, -1).trim();
  }
  key = key.replace(/^bearer\s+/i, '').trim();
  while (
    key.length >= 2 &&
    ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'")))
  ) {
    key = key.slice(1, -1).trim();
  }
  return key;
}

export function buildCustomApiAuthHeaders(authMode: CustomApiAuthMode = 'env'): {
  headers: Record<string, string>;
  schemeSummary: string;
} {
  const bareKey = normalizeCustomApiKey(process.env.CUSTOM_LEGAL_API_KEY);
  const envHeaderName =
    (process.env.CUSTOM_LEGAL_API_AUTH_HEADER || 'Authorization').trim() || 'Authorization';
  const envPrefix = normalizeAuthPrefix(envHeaderName, process.env.CUSTOM_LEGAL_API_AUTH_PREFIX);

  if (!bareKey) {
    return { headers: {}, schemeSummary: 'none (no CUSTOM_LEGAL_API_KEY)' };
  }

  if (authMode === 'x-api-key') {
    return {
      headers: { 'X-API-Key': bareKey },
      schemeSummary: 'X-API-Key (raw)',
    };
  }

  if (authMode === 'bearer') {
    return {
      headers: { Authorization: `Bearer ${bareKey}` },
      schemeSummary: 'Authorization: Bearer',
    };
  }

  if (authMode === 'both') {
    return {
      headers: {
        'X-API-Key': bareKey,
        Authorization: `Bearer ${bareKey}`,
      },
      schemeSummary: 'X-API-Key (raw) + Authorization: Bearer',
    };
  }

  // 'env' mode: respect server environment variables with normalized bare key
  const finalValue = envPrefix ? `${envPrefix}${bareKey}` : bareKey;

  return {
    headers: { [envHeaderName]: finalValue },
    schemeSummary: envPrefix
      ? `${envHeaderName}: ${envPrefix.trim()}`
      : `${envHeaderName} (raw)`,
  };
}

export function getCustomApiServerStatus(): CustomApiServerStatus {
  const { url, error } = parseValidatedBaseUrl();
  const authHeader =
    (process.env.CUSTOM_LEGAL_API_AUTH_HEADER || 'Authorization').trim() || 'Authorization';
  const authPrefix = normalizeAuthPrefix(authHeader, process.env.CUSTOM_LEGAL_API_AUTH_PREFIX);
  const normalizedKey = normalizeCustomApiKey(process.env.CUSTOM_LEGAL_API_KEY);
  const hasApiKey = normalizedKey.length > 0;
  const effectiveAuthScheme = hasApiKey
    ? authPrefix
      ? `${authHeader}: ${authPrefix.trim()}`
      : `${authHeader} (raw)`
    : 'none';

  return {
    configured: Boolean(url) && !error,
    host: url ? url.host : null,
    basePath: url ? url.pathname : null,
    hasApiKey,
    keyLength: normalizedKey.length,
    keyPrefix: hasApiKey ? normalizedKey.slice(0, 4) : null,
    authHeader,
    authPrefix,
    effectiveAuthScheme,
    defaultTimeoutMs: resolveCustomApiTimeoutMs(),
    ...(error ? { validationError: error } : {}),
  };
}

function mapParamType(paramType: string): Type {
  switch (paramType) {
    case 'number':
      return Type.NUMBER;
    case 'boolean':
      return Type.BOOLEAN;
    case 'array':
      return Type.ARRAY;
    default:
      return Type.STRING;
  }
}

export function buildGeminiFunctionDeclarations(tools: CustomApiToolDef[]): FunctionDeclaration[] {
  return tools
    .filter((t) => t.name.trim())
    .map((tool) => {
      const properties: Record<string, Record<string, unknown>> = {};
      const required: string[] = [];

      for (const param of tool.parameters) {
        const cleanName = param.name.trim();
        if (!cleanName) continue;
        const prop: Record<string, unknown> = {
          type: mapParamType(param.type),
          description: param.description || cleanName,
        };
        if (param.type === 'array') {
          prop.items = { type: Type.STRING };
        }
        if (param.type === 'string' && Array.isArray(param.enumValues) && param.enumValues.length > 0) {
          prop.enum = param.enumValues;
        }
        properties[cleanName] = prop;
        if (param.required) {
          required.push(cleanName);
        }
      }

      // Gemini requires non-empty properties on OBJECT parameters
      if (Object.keys(properties).length === 0) {
        properties.query = {
          type: Type.STRING,
          description: 'Search query string',
        };
      }

      return {
        name: tool.name.trim().replace(/[^a-zA-Z0-9_]/g, '_'),
        description: tool.description || `Call custom API endpoint ${tool.method} ${tool.path}`,
        parameters: {
          type: Type.OBJECT,
          properties,
          ...(required.length > 0 ? { required } : {}),
        },
      } as FunctionDeclaration;
    });
}

function buildSafeRelativePath(
  tool: CustomApiToolDef,
  args: Record<string, unknown>
): { relativePath: string; remainingArgs: Record<string, unknown>; error?: string } {
  const rawPath = (tool.path || '/').trim();
  if (rawPath.includes('://') || rawPath.startsWith('//') || rawPath.includes('..')) {
    return {
      relativePath: '/',
      remainingArgs: args,
      error: `Invalid endpoint path "${rawPath}". Must be a relative path without "://" or "..".`,
    };
  }

  const remainingArgs: Record<string, unknown> = { ...args };
  const substituted = rawPath.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key: string) => {
    const val = remainingArgs[key];
    delete remainingArgs[key];
    let strVal = val !== undefined && val !== null ? String(val).trim() : '';
    // Gracefully extract numeric Jade article_id if a full jade.io URL was passed
    if (key === 'article_id') {
      const jadeMatch = strVal.match(/jade\.io\/article\/(\d+)/i);
      if (jadeMatch?.[1]) {
        strVal = jadeMatch[1];
      }
    }
    return encodeURIComponent(strVal);
  });

  const normalized = substituted.startsWith('/') ? substituted : `/${substituted}`;
  return { relativePath: normalized, remainingArgs };
}

/**
 * Field-aware JSON compaction that guarantees valid JSON output, preserves source identifiers
 * and metadata keys, trims verbose text fields first, trims trailing array items only if needed,
 * and attaches explicit _truncation metadata.
 */
export function compactJsonPayload(value: unknown, maxChars = DEFAULT_MAX_PAYLOAD_CHARS): unknown {
  const budget = resolveMaxPayloadChars(maxChars);
  const rawSerialized = typeof value === 'string' ? value : JSON.stringify(value);
  if (!rawSerialized || rawSerialized.length <= budget) {
    return value;
  }

  const originalChars = rawSerialized.length;

  // Plain text / non-JSON string payload
  if (typeof value === 'string') {
    const sliceLimit = Math.max(500, budget - 260);
    const compactedText = `${value.slice(0, sliceLimit)}… [truncated]`;
    const result = {
      text: compactedText,
      _truncation: {
        truncated: true,
        strategy: 'text_slice',
        originalChars,
        compactedChars: 0,
        maxPayloadChars: budget,
        preservedIdentifiers: false,
      },
    };
    result._truncation.compactedChars = JSON.stringify(result).length;
    return result;
  }

  if (value === null || typeof value !== 'object') {
    return value;
  }

  const cloneWithLimits = (
    node: unknown,
    stringLimit: number,
    arrayLimit: number,
    stats: { truncatedFields: Set<string>; droppedArrayItems: number },
    parentKey?: string,
    depth = 0
  ): unknown => {
    if (node === null || node === undefined) return node;
    if (typeof node === 'string') {
      const lowerKey = (parentKey || '').toLowerCase();
      if (PRESERVED_IDENTIFIER_KEYS.has(lowerKey) || node.length <= stringLimit) {
        return node;
      }
      if (parentKey) stats.truncatedFields.add(parentKey);
      return `${node.slice(0, stringLimit)}… [truncated ${node.length - stringLimit} chars]`;
    }
    if (typeof node !== 'object') return node;
    if (depth > 8) return '[nested object omitted]';

    if (Array.isArray(node)) {
      const keepCount = Math.min(node.length, arrayLimit);
      if (node.length > keepCount) {
        stats.droppedArrayItems += node.length - keepCount;
      }
      const nextArr: unknown[] = [];
      for (let i = 0; i < keepCount; i++) {
        nextArr.push(cloneWithLimits(node[i], stringLimit, arrayLimit, stats, parentKey, depth + 1));
      }
      return nextArr;
    }

    const obj = node as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    // Preserve identifier/metadata keys first
    for (const [k, v] of Object.entries(obj)) {
      out[k] = cloneWithLimits(v, stringLimit, arrayLimit, stats, k, depth + 1);
    }
    return out;
  };

  // Progressive compaction passes: trim verbose body text first, only trim array counts if still over budget
  const passes: Array<{ stringLimit: number; arrayLimit: number }> = [
    { stringLimit: 1800, arrayLimit: 100 },
    { stringLimit: 900, arrayLimit: 50 },
    { stringLimit: 450, arrayLimit: 25 },
    { stringLimit: 240, arrayLimit: 15 },
    { stringLimit: 140, arrayLimit: 8 },
    { stringLimit: 80, arrayLimit: 5 },
  ];

  for (const pass of passes) {
    const stats = { truncatedFields: new Set<string>(), droppedArrayItems: 0 };
    const candidate = cloneWithLimits(value, pass.stringLimit, pass.arrayLimit, stats);
    const meta = {
      truncated: true,
      strategy: 'field_aware_json',
      originalChars,
      compactedChars: 0,
      maxPayloadChars: budget,
      preservedIdentifiers: true,
      truncatedFields: Array.from(stats.truncatedFields).slice(0, 20),
      droppedArrayItems: stats.droppedArrayItems,
    };

    const wrapped = Array.isArray(candidate)
      ? { items: candidate, _truncation: meta }
      : { ...(candidate as Record<string, unknown>), _truncation: meta };

    const length = JSON.stringify(wrapped).length;
    if (length <= budget) {
      meta.compactedChars = length;
      return wrapped;
    }
  }

  // Final guaranteed-valid JSON fallback preserving extracted source identifiers
  const extractedIds: Array<Record<string, unknown>> = [];
  const collectIdentifiers = (node: unknown, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 5 || extractedIds.length >= 20) return;
    if (Array.isArray(node)) {
      for (const item of node) collectIdentifiers(item, depth + 1);
      return;
    }
    const obj = node as Record<string, unknown>;
    const idRecord: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (
        PRESERVED_IDENTIFIER_KEYS.has(k.toLowerCase()) &&
        (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
      ) {
        idRecord[k] = typeof v === 'string' ? v.slice(0, 240) : v;
      }
    }
    if (Object.keys(idRecord).length > 0) {
      extractedIds.push(idRecord);
    }
    for (const v of Object.values(obj)) {
      if (v && typeof v === 'object') collectIdentifiers(v, depth + 1);
    }
  };
  collectIdentifiers(value);

  const fallback = {
    preservedRecords: extractedIds,
    _truncation: {
      truncated: true,
      strategy: 'identifier_summary_fallback',
      originalChars,
      compactedChars: 0,
      maxPayloadChars: budget,
      preservedIdentifiers: true,
      retainedIdentifierRecords: extractedIds.length,
    },
  };
  fallback._truncation.compactedChars = JSON.stringify(fallback).length;
  return fallback;
}

export async function executeSingleCustomToolCall(params: {
  round: number;
  tool: CustomApiToolDef;
  callId?: string;
  args: Record<string, unknown>;
  executionMode: 'dry-run' | 'live';
  authMode?: CustomApiAuthMode;
  timeoutMs?: number;
  maxPayloadChars?: number;
}): Promise<{
  trace: CustomToolCallTrace;
  toolResponsePayload: Record<string, unknown>;
  failFast: boolean;
  failureKind?: CustomToolCallTrace['failureKind'];
}> {
  const startedAt = Date.now();
  const { round, tool, callId, args, executionMode } = params;
  const method = tool.method === 'POST' ? 'POST' : 'GET';
  const timeoutMs = resolveCustomApiTimeoutMs(params.timeoutMs);
  const maxPayloadChars = resolveMaxPayloadChars(params.maxPayloadChars);

  const { relativePath, remainingArgs, error: pathError } = buildSafeRelativePath(tool, args);
  if (pathError) {
    const trace: CustomToolCallTrace = {
      round,
      toolName: tool.name,
      callId,
      args,
      executionMode,
      resolvedMethod: method,
      resolvedPath: tool.path,
      durationMs: Date.now() - startedAt,
      responsePreview: { error: pathError },
      error: pathError,
      failureKind: 'config_error',
    };
    return {
      trace,
      toolResponsePayload: { error: pathError },
      failFast: true,
      failureKind: 'config_error',
    };
  }

  let displayPath = relativePath;
  if (method === 'GET') {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(remainingArgs)) {
      if (v === undefined || v === null || v === '') continue;
      if (Array.isArray(v)) {
        v.forEach((item) => qs.append(k, String(item)));
      } else {
        qs.set(k, String(v));
      }
    }
    const queryStr = qs.toString();
    if (queryStr) {
      displayPath = `${relativePath}${relativePath.includes('?') ? '&' : '?'}${queryStr}`;
    }
  }

  if (executionMode === 'dry-run') {
    const { schemeSummary } = buildCustomApiAuthHeaders(params.authMode || 'env');
    const plannedPayload = {
      status: 'dry_run_recorded',
      plannedRequest: {
        method,
        path: displayPath,
        ...(method === 'POST' ? { body: remainingArgs } : {}),
        timeoutMs,
        authScheme: `${schemeSummary} [NOT SENT IN DRY-RUN]`,
      },
      note: 'Dry-run mode captured the exact tool call and query parameters generated by Gemini without executing a live HTTP request.',
    };
    const trace: CustomToolCallTrace = {
      round,
      toolName: tool.name,
      callId,
      args,
      executionMode: 'dry-run',
      resolvedMethod: method,
      resolvedPath: displayPath,
      durationMs: Date.now() - startedAt,
      responsePreview: plannedPayload,
    };
    return { trace, toolResponsePayload: plannedPayload, failFast: false };
  }

  // Live execution via server-side environment credentials
  const { url: baseUrl, error: baseError } = parseValidatedBaseUrl();
  if (!baseUrl || baseError) {
    const msg =
      baseError ||
      'Live mode requires CUSTOM_LEGAL_API_BASE_URL to be configured in Settings > Secrets.';
    const trace: CustomToolCallTrace = {
      round,
      toolName: tool.name,
      callId,
      args,
      executionMode: 'live',
      resolvedMethod: method,
      resolvedPath: displayPath,
      durationMs: Date.now() - startedAt,
      responsePreview: { error: msg },
      error: msg,
      failureKind: 'config_error',
    };
    return {
      trace,
      toolResponsePayload: { error: msg },
      failFast: true,
      failureKind: 'config_error',
    };
  }

  // Resolve relative path cleanly against base path without losing base path prefix
  const baseStr = baseUrl.toString().replace(/\/+$/, '');
  const fullTargetUrl = new URL(`${baseStr}${displayPath}`);
  if (fullTargetUrl.origin !== baseUrl.origin || isPrivateOrBlockedHost(fullTargetUrl.hostname)) {
    const msg = 'Blocked outbound request: resolved URL escaped configured API origin.';
    const trace: CustomToolCallTrace = {
      round,
      toolName: tool.name,
      callId,
      args,
      executionMode: 'live',
      resolvedMethod: method,
      resolvedPath: displayPath,
      durationMs: Date.now() - startedAt,
      responsePreview: { error: msg },
      error: msg,
      failureKind: 'config_error',
    };
    return {
      trace,
      toolResponsePayload: { error: msg },
      failFast: true,
      failureKind: 'config_error',
    };
  }

  const { headers: authHeaders, schemeSummary } = buildCustomApiAuthHeaders(params.authMode || 'env');
  const headers: Record<string, string> = {
    Accept: 'application/json, text/plain;q=0.9',
    'User-Agent': 'grounding-lab-adapter/1.1',
    ...authHeaders,
  };
  if (method === 'POST') {
    headers['Content-Type'] = 'application/json';
  }

  try {
    const resp = await fetch(fullTargetUrl.toString(), {
      method,
      headers,
      ...(method === 'POST' ? { body: JSON.stringify(remainingArgs) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });

    const contentType = resp.headers.get('content-type') || '';
    const rawBody = await resp.text();
    const rawBytes = Buffer.byteLength(rawBody, 'utf8');
    let parsedBody: unknown = rawBody;
    const looksLikeJson =
      contentType.includes('application/json') ||
      rawBody.trimStart().startsWith('{') ||
      rawBody.trimStart().startsWith('[');

    // Always parse upstream JSON cleanly (full support up to 120 KB+ without ever byte-slicing raw JSON before JSON.parse)
    if (looksLikeJson && rawBytes <= HARD_UPSTREAM_JSON_SAFETY_BYTES) {
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        parsedBody =
          rawBytes > MAX_UPSTREAM_JSON_PARSE_BYTES
            ? rawBody.slice(0, MAX_UPSTREAM_JSON_PARSE_BYTES)
            : rawBody;
      }
    } else if (rawBytes > HARD_UPSTREAM_JSON_SAFETY_BYTES) {
      parsedBody = {
        error: `Upstream response exceeded ${(HARD_UPSTREAM_JSON_SAFETY_BYTES / 1024).toFixed(0)} KB safety ceiling (${(rawBytes / 1024).toFixed(1)} KB).`,
        preview: rawBody.slice(0, 2000),
      };
    }

    const compacted = compactJsonPayload(parsedBody, maxPayloadChars);
    let failureKind: CustomToolCallTrace['failureKind'] | undefined;
    let failFast = false;
    let errorMsg: string | undefined;

    if (!resp.ok) {
      if (resp.status === 401 || resp.status === 403) {
        failureKind = 'auth_error';
        failFast = true;
        errorMsg = `Authentication failed (HTTP ${resp.status} ${resp.statusText}) using ${schemeSummary}.`;
      } else if (resp.status >= 500) {
        failureKind = 'transport_error';
        failFast = true;
        errorMsg = `Upstream server error (HTTP ${resp.status} ${resp.statusText}).`;
      } else {
        failureKind = 'http_error';
        errorMsg = `HTTP ${resp.status} ${resp.statusText}`;
      }
    }

    const trace: CustomToolCallTrace = {
      round,
      toolName: tool.name,
      callId,
      args,
      executionMode: 'live',
      resolvedMethod: method,
      resolvedPath: displayPath,
      httpStatus: resp.status,
      durationMs: Date.now() - startedAt,
      responsePreview: compacted,
      ...(errorMsg ? { error: errorMsg } : {}),
      ...(failureKind ? { failureKind } : {}),
    };

    return {
      trace,
      toolResponsePayload: {
        httpStatus: resp.status,
        ok: resp.ok,
        data: compacted,
      },
      failFast,
      failureKind,
    };
  } catch (err: any) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    const msg = isTimeout
      ? `Custom API request timed out after ${(timeoutMs / 1000).toFixed(1)}s.`
      : err?.message || 'Custom API transport request failed.';
    const trace: CustomToolCallTrace = {
      round,
      toolName: tool.name,
      callId,
      args,
      executionMode: 'live',
      resolvedMethod: method,
      resolvedPath: displayPath,
      durationMs: Date.now() - startedAt,
      responsePreview: { error: msg },
      error: msg,
      failureKind: 'transport_error',
    };
    return {
      trace,
      toolResponsePayload: { error: msg },
      failFast: true,
      failureKind: 'transport_error',
    };
  }
}

export function formatCustomToolCallAsQuery(trace: CustomToolCallTrace): string {
  const argSummary = Object.entries(trace.args)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}=${typeof v === 'string' ? `"${v}"` : JSON.stringify(v)}`)
    .join(' ');
  return `[${trace.toolName}] ${argSummary || trace.resolvedPath}`;
}

export async function runCustomApiFunctionCallingStage(params: {
  config: SearchRunConfig;
  effectiveModel: string;
  directivePrompt: string;
  customApi: CustomApiAdapterConfig;
}): Promise<{
  answerText: string;
  customToolCalls: CustomToolCallTrace[];
  rawApiCalls: RawApiCallEnvelope[];
  groundingResponses: any[];
  retrievalFailed: boolean;
  failureReason?: string;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}> {
  const { config, effectiveModel, directivePrompt, customApi } = params;
  const ai = getGeminiClient();
  const declarations = buildGeminiFunctionDeclarations(customApi.tools);
  const toolsByName = new Map<string, CustomApiToolDef>();
  for (const t of customApi.tools) {
    toolsByName.set(t.name.trim().replace(/[^a-zA-Z0-9_]/g, '_'), t);
  }

  const toolsPayload: Array<Record<string, unknown>> = [];
  const hasBuiltInTools = Boolean(config.enableGoogleSearch || config.enableUrlContext);
  if (config.enableGoogleSearch) toolsPayload.push({ googleSearch: {} });
  if (config.enableUrlContext) toolsPayload.push({ urlContext: {} });
  if (declarations.length > 0) {
    toolsPayload.push({ functionDeclarations: declarations });
  }

  const thinkingConfig = resolveThinkingConfig(effectiveModel, config.thinkingLevel);

  const systemParts: string[] = [];
  if (config.systemInstruction?.trim()) {
    systemParts.push(config.systemInstruction.trim());
  }
  systemParts.push(
    [
      'You have access to custom API search tools declared via function calling.',
      customApi.executionMode === 'dry-run'
        ? 'DRY-RUN QUERY PLANNING MODE: Plan and emit the exact tool calls (including Boolean queries, statutory citations, jurisdiction filters, and adverse-authority checks) you would execute against the custom API. After tool calls are recorded, explain your query decomposition and search-term logic concisely without fabricating case outcomes.'
        : 'LIVE CUSTOM API MODE: Use the declared API tools systematically—decompose the issue into elements, translate facts into doctrinal/statutory search terms, inspect returned results, refine queries if recall is low or noisy, and verify negative treatment/citations before synthesizing. Never fabricate citations or holdings if API retrieval fails.',
      customApi.queryGrammarNotes?.trim()
        ? `API Query Grammar & Search Logic Rules:\n${customApi.queryGrammarNotes.trim()}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n')
  );

  const systemInstruction = systemParts.join('\n\n');
  const maxRounds =
    customApi.executionMode === 'dry-run'
      ? 1
      : Math.max(1, Math.min(4, Number(customApi.maxToolRounds) || 3));

  const contents: any[] = [{ role: 'user', parts: [{ text: directivePrompt }] }];
  const customToolCalls: CustomToolCallTrace[] = [];
  const rawApiCalls: RawApiCallEnvelope[] = [];
  const groundingResponses: any[] = [];

  let promptTokens = 0;
  let candidateTokens = 0;
  let totalTokens = 0;
  let hasUsage = false;
  let finalText = '';
  let abortedFailFast = false;
  let abortReason: string | undefined;

  const buildReqConfig = () => {
    const cfg: Record<string, unknown> = {
      systemInstruction,
      tools: toolsPayload,
      ...(hasBuiltInTools ? { toolConfig: { includeServerSideToolInvocations: true } } : {}),
      ...(thinkingConfig ? { thinkingConfig } : {}),
      ...(typeof config.seed === 'number' ? { seed: config.seed } : {}),
    };
    return cfg;
  };

  for (let round = 1; round <= maxRounds + 1; round++) {
    const startMs = Date.now();
    const isFinalSynthesisTurn = round > maxRounds;

    const reqPayload: Record<string, unknown> = {
      model: effectiveModel,
      contents: JSON.parse(JSON.stringify(contents)),
      config: isFinalSynthesisTurn
        ? {
            systemInstruction,
            ...(hasBuiltInTools
              ? {
                  tools: [
                    ...(config.enableGoogleSearch ? [{ googleSearch: {} }] : []),
                    ...(config.enableUrlContext ? [{ urlContext: {} }] : []),
                  ],
                }
              : {}),
            ...(thinkingConfig ? { thinkingConfig } : {}),
            ...(typeof config.seed === 'number' ? { seed: config.seed } : {}),
          }
        : buildReqConfig(),
    };

    const resp = await ai.models.generateContent(reqPayload as any);
    const serializedResp = JSON.parse(JSON.stringify(resp));

    rawApiCalls.push({
      stage: isFinalSynthesisTurn
        ? 'Stage 1 — Custom API Tool Synthesis'
        : `Stage 1 (Custom API Round ${round})`,
      model: effectiveModel,
      durationMs: Date.now() - startMs,
      request: reqPayload,
      response: serializedResp,
      usageMetadata: resp.usageMetadata
        ? {
            promptTokenCount: resp.usageMetadata.promptTokenCount,
            candidatesTokenCount: resp.usageMetadata.candidatesTokenCount,
            totalTokenCount: resp.usageMetadata.totalTokenCount,
          }
        : undefined,
    });

    groundingResponses.push(serializedResp);

    if (resp.usageMetadata) {
      hasUsage = true;
      promptTokens += resp.usageMetadata.promptTokenCount ?? 0;
      candidateTokens += resp.usageMetadata.candidatesTokenCount ?? 0;
      totalTokens += resp.usageMetadata.totalTokenCount ?? 0;
    }

    const modelContent = resp.candidates?.[0]?.content;
    const functionCalls = resp.functionCalls ?? [];

    if (!functionCalls.length || isFinalSynthesisTurn) {
      finalText = resp.text ?? finalText;
      break;
    }

    if (modelContent) {
      contents.push(modelContent);
    }

    const roundResults = await Promise.all(
      functionCalls.map(async (fc) => {
        const fnName = String(fc.name || '');
        const toolDef = toolsByName.get(fnName);
        const fcArgs =
          fc.args && typeof fc.args === 'object' && !Array.isArray(fc.args)
            ? (fc.args as Record<string, unknown>)
            : {};

        if (!toolDef) {
          const errMsg = `Unknown tool "${fnName}".`;
          const trace: CustomToolCallTrace = {
            round,
            toolName: fnName,
            callId: fc.id,
            args: fcArgs,
            executionMode: customApi.executionMode,
            resolvedMethod: 'GET',
            resolvedPath: '/',
            durationMs: 0,
            responsePreview: { error: errMsg },
            error: errMsg,
            failureKind: 'config_error',
          };
          return {
            trace,
            responsePart: {
              functionResponse: {
                ...(fc.id ? { id: fc.id } : {}),
                name: fnName,
                response: { error: errMsg },
              },
            },
            failFast: false,
          };
        }

        const { trace, toolResponsePayload, failFast } = await executeSingleCustomToolCall({
          round,
          tool: toolDef,
          callId: fc.id,
          args: fcArgs,
          executionMode: customApi.executionMode,
          authMode: customApi.authMode,
          timeoutMs: customApi.timeoutMs,
          maxPayloadChars: customApi.maxPayloadChars,
        });

        return {
          trace,
          responsePart: {
            functionResponse: {
              ...(fc.id ? { id: fc.id } : {}),
              name: fnName,
              response: toolResponsePayload,
            },
          },
          failFast,
        };
      })
    );

    const responseParts: any[] = [];
    for (const item of roundResults) {
      customToolCalls.push(item.trace);
      responseParts.push(item.responsePart);
      if (customApi.executionMode === 'live' && item.failFast && !abortedFailFast) {
        abortedFailFast = true;
        abortReason =
          item.trace.error ||
          `Fail-fast abort on ${item.trace.toolName} (${item.trace.resolvedMethod} ${item.trace.resolvedPath}).`;
      }
    }

    if (abortedFailFast) {
      break;
    }

    contents.push({
      role: 'user',
      parts: responseParts,
    });
  }

  // Also check if live custom API mode had calls attempted and zero succeeded
  let retrievalFailed = abortedFailFast;
  let failureReason = abortReason;

  if (customApi.executionMode === 'live' && !retrievalFailed) {
    const liveCalls = customToolCalls.filter((c) => c.executionMode === 'live');
    const succeeded = liveCalls.filter((c) => !c.error && (c.httpStatus ?? 200) < 400);
    if (liveCalls.length > 0 && succeeded.length === 0) {
      retrievalFailed = true;
      const firstErr = liveCalls.find((c) => c.error)?.error || 'All custom API tool calls failed.';
      failureReason = `Custom API retrieval failed (${liveCalls.length}/${liveCalls.length} calls failed): ${firstErr}`;
    }
  }

  return {
    answerText: retrievalFailed
      ? `[FAIL-FAST RETRIEVAL FAILURE] ${failureReason}`
      : finalText,
    customToolCalls,
    rawApiCalls,
    groundingResponses,
    retrievalFailed,
    failureReason,
    usageMetadata: hasUsage
      ? {
          promptTokenCount: promptTokens,
          candidatesTokenCount: candidateTokens,
          totalTokenCount: totalTokens,
        }
      : undefined,
  };
}
