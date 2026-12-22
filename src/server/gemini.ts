import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import { setTimeout as sleep } from 'node:timers/promises';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { SearchModelId, ThinkingLevelChoice } from '../types/search.ts';

const DEFAULT_GEMINI_REQUEST_TIMEOUT_MS = 180_000;
const MIN_GEMINI_REQUEST_TIMEOUT_MS = 10_000;
const MAX_GEMINI_REQUEST_TIMEOUT_MS = 360_000;

export function resolveGeminiRequestTimeoutMs(
  envValue: string | undefined = process.env.GEMINI_REQUEST_TIMEOUT_MS
): number {
  const raw = (envValue ?? '').trim();
  if (!raw) return DEFAULT_GEMINI_REQUEST_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_GEMINI_REQUEST_TIMEOUT_MS;
  }
  return Math.min(
    MAX_GEMINI_REQUEST_TIMEOUT_MS,
    Math.max(MIN_GEMINI_REQUEST_TIMEOUT_MS, Math.trunc(parsed))
  );
}

const GEMINI_REQUEST_TIMEOUT_MS = resolveGeminiRequestTimeoutMs();

let sharedClient: GoogleGenAI | null = null;
let sharedBetaClient: GoogleGenAI | null = null;

export function getGeminiClient(): GoogleGenAI {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please verify your API key in Settings > Secrets.'
    );
  }
  if (!sharedClient) {
    sharedClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        timeout: GEMINI_REQUEST_TIMEOUT_MS,
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return sharedClient;
}

export function getDeepResearchGeminiClient(): GoogleGenAI {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please verify your API key in Settings > Secrets.'
    );
  }
  if (!sharedBetaClient) {
    sharedBetaClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: 'v1beta',
      httpOptions: {
        timeout: GEMINI_REQUEST_TIMEOUT_MS,
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return sharedBetaClient;
}

function isTransientTimeoutOrSocketError(error: unknown): boolean {
  if (!error) return false;
  const name = error instanceof Error ? error.name : String((error as { name?: unknown }).name || '');
  const message =
    error instanceof Error
      ? error.message
      : typeof (error as { message?: unknown }).message === 'string'
        ? String((error as { message: string }).message)
        : String(error);
  const code =
    typeof (error as { code?: unknown }).code === 'string'
      ? String((error as { code: string }).code)
      : '';
  const combined = `${name} ${code} ${message}`;
  return /AbortError|timed out|ETIMEDOUT|ECONNRESET|fetch failed/i.test(combined);
}

export async function generateContentWithTimeout(
  ai: GoogleGenAI,
  request: Record<string, any>,
  timeoutMs = GEMINI_REQUEST_TIMEOUT_MS,
  backoffMs = 1500,
  maxAttempts = 2
): Promise<any> {
  const attempts = Math.max(1, Math.floor(maxAttempts));
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reqWithSignal = {
      ...request,
      config: {
        ...(request.config || {}),
        abortSignal: controller.signal,
      },
    };

    try {
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          const err = new Error(`Gemini generateContent timed out after ${timeoutMs}ms`);
          err.name = 'AbortError';
          reject(err);
        }, timeoutMs);
      });
      return await Promise.race([
        ai.models.generateContent(reqWithSignal as any),
        timeoutPromise,
      ]);
    } catch (error) {
      lastError = error;
      if (attempt + 1 < attempts && isTransientTimeoutOrSocketError(error)) {
        if (backoffMs > 0) {
          await sleep(backoffMs);
        }
        continue;
      }
      throw error;
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
  throw lastError;
}

export function resolveThinkingConfig(
  model: SearchModelId | string,
  level: ThinkingLevelChoice | undefined
): { thinkingLevel: ThinkingLevel } | undefined {
  if (!level || level === 'auto') return undefined;

  if (model === 'gemini-3.1-flash-lite') {
    if (level === 'XHIGH') return { thinkingLevel: ThinkingLevel.HIGH };
    return { thinkingLevel: ThinkingLevel[level] };
  }

  if (model === 'gemini-4-carbon' || model === 'gemini-4-argon') {
    if (level === 'XHIGH') return { thinkingLevel: ThinkingLevel.HIGH };
    return { thinkingLevel: ThinkingLevel[level] };
  }

  // gemini-4-hydrogen and gemini-4-neon support LOW, MEDIUM, HIGH, XHIGH
  return { thinkingLevel: ThinkingLevel[level] };
}

/**
 * Recursively converts standard JSON Schema types to @google/genai Type values
 * and ensures Type.OBJECT definitions are never empty.
 */
export function normalizeToGeminiSchema(rawSchema: unknown): Record<string, unknown> {
  if (!rawSchema || typeof rawSchema !== 'object') {
    return {
      type: Type.OBJECT,
      properties: {
        summary: { type: Type.STRING, description: 'Concise grounded summary.' },
      },
      required: ['summary'],
    };
  }

  const input = rawSchema as Record<string, unknown>;
  const rawType = typeof input.type === 'string' ? input.type.toUpperCase() : 'OBJECT';

  const typeMap: Record<string, Type> = {
    STRING: Type.STRING,
    NUMBER: Type.NUMBER,
    INTEGER: Type.INTEGER,
    BOOLEAN: Type.BOOLEAN,
    ARRAY: Type.ARRAY,
    OBJECT: Type.OBJECT,
  };

  const mappedType = typeMap[rawType] ?? Type.OBJECT;
  const out: Record<string, unknown> = { type: mappedType };

  if (typeof input.description === 'string' && input.description.trim()) {
    out.description = input.description.trim();
  }

  if (Array.isArray(input.enum) && input.enum.length > 0 && mappedType === Type.STRING) {
    out.enum = input.enum.map(String);
  }

  if (mappedType === Type.OBJECT) {
    const rawProps = (input.properties && typeof input.properties === 'object'
      ? input.properties
      : {}) as Record<string, unknown>;
    const normalizedProps: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(rawProps)) {
      if (key.trim()) {
        normalizedProps[key.trim()] = normalizeToGeminiSchema(val);
      }
    }
    if (Object.keys(normalizedProps).length === 0) {
      normalizedProps.value = { type: Type.STRING, description: 'Extracted value.' };
    }
    out.properties = normalizedProps;

    if (Array.isArray(input.required)) {
      const validRequired = input.required
        .map(String)
        .filter((key) => key in normalizedProps);
      if (validRequired.length > 0) {
        out.required = validRequired;
      }
    }
  } else if (mappedType === Type.ARRAY) {
    out.items = input.items
      ? normalizeToGeminiSchema(input.items)
      : { type: Type.STRING };
  }

  return out;
}

export function formatGeminiError(error: unknown): { status: number; message: string } {
  const err = error as { status?: number; code?: number; message?: string };
  const rawMsg = err?.message || String(error);
  const status = typeof err?.status === 'number' ? err.status : 500;

  if (rawMsg.includes('API_KEY_INVALID') || rawMsg.includes('PERMISSION_DENIED') || status === 403) {
    return {
      status: 403,
      message:
        'API key error or permission denied. Verify your key in Settings > Secrets, or switch to gemini-4-hydrogen if using a free-tier key.',
    };
  }
  if (rawMsg.includes('RESOURCE_EXHAUSTED') || status === 429) {
    return {
      status: 429,
      message:
        'Quota limit reached (429). If using a paid-tier model (gemini-4-neon, gemini-4-carbon, or Deep Research), select a billing-enabled API key in Settings > Secrets or switch to gemini-4-hydrogen.',
    };
  }
  if (rawMsg.includes('NOT_FOUND') || status === 404) {
    return {
      status: 404,
      message: `Requested Gemini model or resource was not found: ${rawMsg}`,
    };
  }

  return {
    status: status >= 400 && status < 600 ? status : 500,
    message: rawMsg,
  };
}
