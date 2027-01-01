import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { LiveServerMessage, Modality } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import {
  formatGeminiError,
  getDeepResearchGeminiClient,
  getGeminiClient,
} from './src/server/gemini.ts';
import { getCustomApiServerStatus } from './src/server/customApiAdapter.ts';
import { checkAuslawHealth } from './src/server/auslawAdapter.ts';
import { checkDatabaseHealth, isDatabaseConfigured } from './src/db/index.ts';
import {
  buildLlmDocumentationJson,
  buildLlmDocumentationMarkdown,
} from './src/lib/llmDocumentation.ts';
import {
  createDefaultConfig,
  mergeSearchRunConfig,
  migrateLegacyAusLawCustomApi,
  VALID_ANALYSIS_MODELS,
  VALID_SEARCH_MODELS,
} from './src/lib/defaults.ts';
import { buildOpenApiSpecObject, compileOpenApiYaml } from './src/lib/toolCompiler.ts';
import {
  buildRunFromDeepResearch,
  executeGroundedSearch,
  executeLegalDiscovery,
  interpolatePrompt,
  runStageBenchmark,
  verifyClaimWithUrlContext,
} from './src/server/searchEngine.ts';
import {
  clearChatSessionForUser,
  createDeepResearchJob,
  DatabaseUnavailableError,
  deleteBenchmarkRun,
  deletePlaybookForUser,
  deleteSearchRunForUser,
  getDeepResearchJob,
  listBenchmarkRuns,
  listChatMessagesForUser,
  listDeepResearchJobs,
  listPlaybooksForUser,
  listSearchRunsForUser,
  saveBenchmarkRun,
  saveChatMessagesForUser,
  saveSearchRunForUser,
  updateDeepResearchJob,
  upsertPlaybookForUser,
} from './src/db/repository.ts';
import {
  BENCHMARK_SUITES,
  getBenchmarkSuiteById,
  runStandardsBenchmarkSuite,
} from './src/server/benchmarkSuite.ts';
import {
  authenticateUpgradeRequest,
  AuthRequest,
  getMachineUserIdentity,
  isMachineApiKeyConfigured,
  requireAuth,
  resolveWorkspacePrincipal,
} from './src/middleware/auth.ts';
import {
  handleMcpDelete,
  handleMcpGet,
  handleMcpPost,
  isSafePublicHttpUrl,
  persistRunForRequest,
} from './src/server/mcpServer.ts';
import type {
  AnalysisModelId,
  BenchmarkCaseRunResult,
  BenchmarkDimensionScores,
  BenchmarkRunRecord,
  BenchmarkStageScoresSummary,
  BenchmarkSuiteId,
  ChatModelId,
  SearchModelId,
  SearchPlaybook,
  SearchRunConfig,
  SearchRunRecord,
  ToolResponseMode,
} from './src/types/search.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

function validateSeedUrlsList(seedUrls: unknown): { ok: true; urls: string[] } | { ok: false; error: string } {
  if (!Array.isArray(seedUrls) || seedUrls.length === 0) {
    return { ok: true, urls: [] };
  }
  const validated: string[] = [];
  for (const raw of seedUrls) {
    const check = isSafePublicHttpUrl(String(raw));
    if (!check.ok) {
      return { ok: false, error: `Invalid seedUrl (${String(raw)}): ${check.error || 'disallowed URL'}` };
    }
    validated.push(check.url);
  }
  return { ok: true, urls: validated };
}

function isAllowedWsOrigin(originHeader: string | undefined, hostHeader: string | undefined): boolean {
  if (!originHeader) return false;
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  const publicUrl = (process.env.PUBLIC_APP_URL || '').trim();
  if (publicUrl) {
    try {
      if (parsed.origin === new URL(publicUrl).origin) return true;
    } catch {
      // Ignore malformed PUBLIC_APP_URL
    }
  }
  if (hostHeader && parsed.host === hostHeader) {
    return true;
  }
  return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]';
}

function sendErrorResponse(res: express.Response, error: unknown, fallbackMessage: string) {
  if (error instanceof DatabaseUnavailableError || (error as { statusCode?: number })?.statusCode === 503) {
    return res.status(503).json({ error: error instanceof Error ? error.message : 'Service unavailable.' });
  }
  const msg = error instanceof Error ? error.message : fallbackMessage;
  return res.status(500).json({ error: msg || fallbackMessage });
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', async (_req, res) => {
    const [database, auslawAdapter] = await Promise.all([
      checkDatabaseHealth(1500),
      checkAuslawHealth(),
    ]);
    res.json({
      ok: true,
      service: 'grounding-lab',
      timestamp: new Date().toISOString(),
      machineAuthConfigured: isMachineApiKeyConfigured(),
      deepResearchPersistence: isDatabaseConfigured() ? 'postgres' : 'unconfigured',
      database,
      auslawAdapter,
      mcpEndpoint: '/mcp',
    });
  });

  // =========================================================================
  // Stateless Streamable HTTP MCP Endpoint (NEXUS / LangGraph / MCP Clients)
  // =========================================================================
  app.post('/mcp', requireAuth, handleMcpPost);
  app.get('/mcp', requireAuth, handleMcpGet);
  app.delete('/mcp', requireAuth, handleMcpDelete);

  // =========================================================================
  // Cloud SQL Persistence Routes (Works without sign-in; isolated per user when signed in)
  // =========================================================================
  app.get('/api/runs', requireAuth, async (req: AuthRequest, res) => {
    try {
      const principal = resolveWorkspacePrincipal(req, 'ui:workspace');
      if (!principal) {
        return res.status(401).json({ error: 'Unauthorized: Sign-in required to load search runs.' });
      }
      const rows = await listSearchRunsForUser(principal.uid);
      const runs = rows.map((row) => row.resultJson as SearchRunRecord);
      res.json({ runs });
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Failed to load search runs.' });
    }
  });

  app.post('/api/runs', requireAuth, async (req: AuthRequest, res) => {
    try {
      const principal = resolveWorkspacePrincipal(req, 'ui:workspace');
      if (!principal) {
        return res.status(401).json({ error: 'Unauthorized: Sign-in required to save search runs.' });
      }
      const run = req.body?.run as SearchRunRecord | undefined;
      if (!run || !run.id) {
        return res.status(400).json({ error: 'Invalid search run payload.' });
      }
      const saved = await saveSearchRunForUser(
        principal.uid,
        principal.email || 'machine@grounding-lab.local',
        principal.name || null,
        {
          id: run.id,
          parentRunId: run.parentRunId ?? null,
          title: run.title,
          configFingerprint: run.configFingerprint,
          model: run.config.model,
          executionMode: run.config.searchDepth,
          prompt: run.resolvedPrompt,
          configJson: run.config,
          resultJson: run,
          durationMs: run.durationMs,
        }
      );
      res.json({ saved: Boolean(saved), persisted: Boolean(saved), id: run.id });
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Failed to save search run.' });
    }
  });

  app.delete('/api/runs/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const principal = resolveWorkspacePrincipal(req, 'ui:workspace');
      if (!principal) {
        return res.status(401).json({ error: 'Unauthorized: Sign-in required to delete search runs.' });
      }
      const runId = String(req.params.id || '');
      if (!runId) return res.status(400).json({ error: 'Missing run ID.' });
      await deleteSearchRunForUser(principal.uid, runId);
      res.json({ deleted: true });
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Failed to delete search run.' });
    }
  });

  app.get('/api/playbooks', requireAuth, async (req: AuthRequest, res) => {
    try {
      const principal = resolveWorkspacePrincipal(req, 'ui:workspace');
      if (!principal) {
        return res.status(401).json({ error: 'Unauthorized: Sign-in required to load playbooks.' });
      }
      const rows = await listPlaybooksForUser(principal.uid);
      const items: SearchPlaybook[] = rows.map((row) => {
        const rawConfig = row.configJson as SearchRunConfig;
        const migratedCustomApi = migrateLegacyAusLawCustomApi(rawConfig?.customApi);
        const config =
          migratedCustomApi && migratedCustomApi !== rawConfig?.customApi
            ? { ...rawConfig, customApi: migratedCustomApi }
            : rawConfig;
        return {
          id: row.id,
          name: row.name,
          description: row.description,
          category: row.category,
          config,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        };
      });
      res.json({ playbooks: items });
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Failed to load playbooks.' });
    }
  });

  app.post('/api/playbooks', requireAuth, async (req: AuthRequest, res) => {
    try {
      const principal = resolveWorkspacePrincipal(req, 'ui:workspace');
      if (!principal) {
        return res.status(401).json({ error: 'Unauthorized: Sign-in required to save playbooks.' });
      }
      const pb = req.body?.playbook as SearchPlaybook | undefined;
      if (!pb || !pb.id || !pb.name?.trim() || !pb.config) {
        return res.status(400).json({ error: 'Playbook id, name, and config are required.' });
      }
      const migratedCustomApi = migrateLegacyAusLawCustomApi(pb.config.customApi);
      const normalizedConfig =
        migratedCustomApi && migratedCustomApi !== pb.config.customApi
          ? { ...pb.config, customApi: migratedCustomApi }
          : pb.config;
      const saved = await upsertPlaybookForUser(
        principal.uid,
        principal.email || 'machine@grounding-lab.local',
        principal.name || null,
        {
          id: pb.id,
          name: pb.name.trim(),
          description: String(pb.description || ''),
          category: String(pb.category || 'General'),
          configJson: normalizedConfig,
        }
      );
      res.json({
        persisted: isDatabaseConfigured(),
        playbook: {
          id: saved.id,
          name: saved.name,
          description: saved.description,
          category: saved.category,
          config: saved.configJson as SearchRunConfig,
          createdAt: saved.createdAt.toISOString(),
          updatedAt: saved.updatedAt.toISOString(),
        },
      });
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Failed to save playbook.' });
    }
  });

  app.delete('/api/playbooks/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const principal = resolveWorkspacePrincipal(req, 'ui:workspace');
      if (!principal) {
        return res.status(401).json({ error: 'Unauthorized: Sign-in required to delete playbooks.' });
      }
      const id = String(req.params.id || '');
      if (!id) return res.status(400).json({ error: 'Missing playbook ID.' });
      await deletePlaybookForUser(principal.uid, id);
      res.json({ deleted: true });
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Failed to delete playbook.' });
    }
  });

  // =========================================================================
  // Custom Legal / External API Server Adapter Status & LLM Docs Endpoint
  // =========================================================================
  app.get('/api/custom-api/status', requireAuth, (_req, res) => {
    res.json(getCustomApiServerStatus());
  });

  app.get('/api/docs/llm', requireAuth, (req, res) => {
    const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000';
    const ctx = {
      customApiStatus: getCustomApiServerStatus(),
      appOrigin: `${protocol}://${host}`,
    };
    if (req.query.format === 'json') {
      return res.json(buildLlmDocumentationJson(ctx));
    }
    res.type('text/markdown; charset=utf-8').send(buildLlmDocumentationMarkdown(ctx));
  });

  const resolveOpenApiOrigin = (req: express.Request): string => {
    const queryOverride = typeof req.query.serverUrl === 'string' ? req.query.serverUrl.trim() : '';
    if (queryOverride && /^https?:\/\//i.test(queryOverride)) {
      return queryOverride.replace(/\/+$/, '');
    }
    const envPublic = (process.env.PUBLIC_APP_URL || '').trim();
    if (envPublic && /^https?:\/\//i.test(envPublic)) {
      return envPublic.replace(/\/+$/, '');
    }
    const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000';
    return `${protocol}://${host}`;
  };

  app.get('/api/openapi.json', requireAuth, (req, res) => {
    res.json(buildOpenApiSpecObject(createDefaultConfig(), resolveOpenApiOrigin(req)));
  });

  app.get('/api/openapi.yaml', requireAuth, (req, res) => {
    res
      .type('application/yaml; charset=utf-8')
      .send(compileOpenApiYaml(createDefaultConfig(), resolveOpenApiOrigin(req)));
  });

  // =========================================================================
  // Gemini Grounded Search, Follow-Up, Verification, Benchmark & LLM Tool Endpoint
  // =========================================================================
  app.post('/api/search/run', requireAuth, async (req: AuthRequest, res) => {
    try {
      const rawConfig = req.body?.config as Partial<SearchRunConfig> | undefined;
      if (!rawConfig || !rawConfig.prompt?.trim()) {
        return res.status(400).json({ error: 'A non-empty search prompt is required.' });
      }

      const config = mergeSearchRunConfig(rawConfig);
      const seedCheck = validateSeedUrlsList(config.seedUrls);
      if (!seedCheck.ok) {
        return res.status(400).json({ error: seedCheck.error });
      }
      config.seedUrls = seedCheck.urls;
      const record = await executeGroundedSearch(config);

      const persisted = await persistRunForRequest(req, record, {
        fallbackLabel: 'ui:search-run',
      });

      res.json({ run: record, persisted });
    } catch (error) {
      const { status, message } = formatGeminiError(error);
      res.status(status).json({ error: message });
    }
  });

  // Dedicated Stage-1 Legal Discovery Preset (3x fan-out + Stages 2A-2D + guaranteed schema + AGLC4 citations)
  app.post('/api/discover/legal', requireAuth, async (req: AuthRequest, res) => {
    try {
      const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? req.body
        : {}) as Record<string, any>;

      const question = typeof body.question === 'string' ? body.question.trim() : '';
      if (!question) {
        return res.status(400).json({ error: 'A non-empty "question" string is required.' });
      }

      const jurisdiction =
        typeof body.jurisdiction === 'string' && body.jurisdiction.trim()
          ? body.jurisdiction.trim()
          : undefined;
      const applicableJurisdictions = Array.isArray(body.applicableJurisdictions)
        ? body.applicableJurisdictions
            .map((j: unknown) => (typeof j === 'string' ? j.trim() : String(j || '').trim()))
            .filter(Boolean)
        : undefined;
      const jurisdictionProfile =
        body.jurisdictionProfile &&
        typeof body.jurisdictionProfile === 'object' &&
        !Array.isArray(body.jurisdictionProfile)
          ? (body.jurisdictionProfile as Record<string, unknown>)
          : undefined;
      const factSummary =
        typeof body.factSummary === 'string' && body.factSummary.trim()
          ? body.factSummary.trim()
          : undefined;
      const searchDepth = body.searchDepth === 'single' ? 'single' : 'fanout';

      const model = VALID_SEARCH_MODELS.includes(body.model as SearchModelId)
        ? (body.model as SearchModelId)
        : undefined;
      const extractionModel = VALID_ANALYSIS_MODELS.includes(body.extractionModel as AnalysisModelId)
        ? (body.extractionModel as AnalysisModelId)
        : undefined;
      const auditingModel = VALID_ANALYSIS_MODELS.includes(body.auditingModel as AnalysisModelId)
        ? (body.auditingModel as AnalysisModelId)
        : undefined;

      const allowedDomains = Array.isArray(body.allowedDomains)
        ? body.allowedDomains.map(String)
        : Array.isArray(body.requiredDomains)
        ? body.requiredDomains.map(String)
        : undefined;
      const blockedDomains = Array.isArray(body.blockedDomains)
        ? body.blockedDomains.map(String)
        : Array.isArray(body.excludedDomains)
        ? body.excludedDomains.map(String)
        : undefined;
      const strictDomains =
        typeof body.strictDomains === 'boolean' ? body.strictDomains : true;

      const validClaimTypes = ['auto', 'statutory', 'common_law', 'equity', 'mixed'] as const;
      const claimType = validClaimTypes.includes(body.claimType)
        ? body.claimType
        : 'auto';
      const asAtDate =
        typeof body.asAtDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.asAtDate.trim())
          ? body.asAtDate.trim()
          : undefined;
      const enableAuslawAdapter =
        typeof body.enableAuslawAdapter === 'boolean' ? body.enableAuslawAdapter : undefined;

      const validRecency = ['any', '24h', '7d', '30d', '1y'] as const;
      const recencyWindow = validRecency.includes(body.recencyWindow)
        ? body.recencyWindow
        : undefined;

      const { discovery, run } = await executeLegalDiscovery({
        question,
        jurisdiction,
        applicableJurisdictions,
        jurisdictionProfile,
        factSummary,
        claimType,
        asAtDate,
        enableAuslawAdapter,
        searchDepth,
        model,
        extractionModel,
        auditingModel,
        allowedDomains,
        blockedDomains,
        strictDomains,
        recencyWindow,
        ...(body.thinkingLevel ? { thinkingLevel: body.thinkingLevel } : {}),
      });

      const persisted = await persistRunForRequest(req, run, {
        fallbackLabel: 'api:discover-legal',
      });

      const rawMode = body.responseMode ?? (req.query.responseMode as string | undefined);
      const mode: ToolResponseMode = rawMode === 'full' ? 'full' : 'compact';
      const groundingFailed =
        run.groundingIntegrity?.status === 'grounding_failed' ||
        run.groundingIntegrity?.status === 'custom_api_failed';

      return res.json({
        responseMode: mode,
        persisted,
        runId: run.id,
        configFingerprint: run.configFingerprint,
        executedAt: run.createdAt,
        durationMs: run.durationMs,
        groundingStatus: groundingFailed ? 'grounding_failed' : run.llmEnvelope.groundingStatus,
        structuredData: groundingFailed ? null : discovery,
        ...discovery,
        discovery: groundingFailed ? null : discovery,
        resolvedCitations: run.resolvedCitations || [],
        discoveries: run.discoveries,
        epistemic: run.epistemic,
        sources: run.llmEnvelope.sources,
        executedQueries: run.executedQueries,
        groundingIntegrity: run.groundingIntegrity,
        stageMetrics: run.stageMetrics,
        llmEnvelope: run.llmEnvelope,
        tokenEstimates: run.tokenEstimates,
        ...(mode === 'full' ? { run } : {}),
      });
    } catch (error) {
      const { status, message } = formatGeminiError(error);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/search/followup', requireAuth, async (req: AuthRequest, res) => {
    try {
      const {
        parentRunId,
        baseConfig,
        query,
        targetDomains,
        requiredDomains,
        excludedDomains,
        depth,
        recencyWindow,
        model,
        extractionModel,
        auditingModel,
        stages,
        strictDomains,
        strictCitations,
        responseMode,
      } = req.body || {};

      if (!query || !String(query).trim()) {
        return res.status(400).json({ error: 'A non-empty follow-up query is required.' });
      }

      const mergedBase = mergeSearchRunConfig(baseConfig);
      const effectiveDomains =
        Array.isArray(targetDomains) && targetDomains.length > 0
          ? targetDomains.map(String)
          : Array.isArray(requiredDomains) && requiredDomains.length > 0
          ? requiredDomains.map(String)
          : mergedBase.allowedDomains;

      const resolvedModel: SearchModelId = VALID_SEARCH_MODELS.includes(model as SearchModelId)
        ? (model as SearchModelId)
        : mergedBase.model === 'deep-research-preview-04-2026'
        ? 'gemini-4-hydrogen'
        : mergedBase.model;

      const followupConfig = mergeSearchRunConfig(
        {
          ...mergedBase,
          model: resolvedModel,
          ...(extractionModel && VALID_ANALYSIS_MODELS.includes(extractionModel as AnalysisModelId)
            ? { extractionModel: extractionModel as AnalysisModelId }
            : {}),
          ...(auditingModel && VALID_ANALYSIS_MODELS.includes(auditingModel as AnalysisModelId)
            ? { auditingModel: auditingModel as AnalysisModelId }
            : {}),
          ...(stages && typeof stages === 'object' ? { stages } : {}),
          prompt: String(query).trim(),
          variables: {},
          searchDepth: depth === 'fanout' ? 'fanout' : depth === 'single' ? 'single' : mergedBase.searchDepth,
          recencyWindow: recencyWindow || mergedBase.recencyWindow || 'any',
          allowedDomains: effectiveDomains,
          blockedDomains: Array.isArray(excludedDomains)
            ? excludedDomains.map(String)
            : mergedBase.blockedDomains,
          strictDomains:
            typeof strictDomains === 'boolean' ? strictDomains : mergedBase.strictDomains,
          strictCitations:
            typeof strictCitations === 'boolean' ? strictCitations : mergedBase.strictCitations,
        },
        mergedBase
      );

      const record = await executeGroundedSearch(followupConfig, {
        parentRunId: parentRunId || null,
        titleOverride: `Follow-up: ${String(query).trim().slice(0, 62)}`,
      });

      const persisted = await persistRunForRequest(req, record, {
        fallbackLabel: 'api:followup',
      });

      const mode: ToolResponseMode =
        responseMode === 'compact' || req.query.responseMode === 'compact' ? 'compact' : 'full';
      if (mode === 'compact') {
        return res.json({
          responseMode: 'compact',
          persisted,
          parentRunId: record.parentRunId,
          llmEnvelope: record.llmEnvelope,
          discoveries: record.discoveries,
          resolvedCitations: record.resolvedCitations || [],
          groundingIntegrity: record.groundingIntegrity,
          stageMetrics: record.stageMetrics,
          tokenEstimates: record.tokenEstimates,
        });
      }

      res.json({
        responseMode: 'full',
        persisted,
        run: record,
        llmEnvelope: record.llmEnvelope,
        discoveries: record.discoveries,
        resolvedCitations: record.resolvedCitations || [],
        groundingIntegrity: record.groundingIntegrity,
        stageMetrics: record.stageMetrics,
        tokenEstimates: record.tokenEstimates,
      });
    } catch (error) {
      const { status, message } = formatGeminiError(error);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/search/verify-url', requireAuth, async (req: AuthRequest, res) => {
    try {
      const { url, claimText, contextQuery, model } = req.body || {};
      if (!url || !claimText) {
        return res.status(400).json({ error: 'Both url and claimText are required.' });
      }
      const urlCheck = isSafePublicHttpUrl(String(url));
      if (!urlCheck.ok) {
        return res.status(400).json({ error: urlCheck.error });
      }
      const safeModel: AnalysisModelId | undefined = VALID_ANALYSIS_MODELS.includes(
        model as AnalysisModelId
      )
        ? (model as AnalysisModelId)
        : undefined;
      const verification = await verifyClaimWithUrlContext({
        url: urlCheck.url,
        claimText: String(claimText),
        contextQuery: String(contextQuery || ''),
        ...(safeModel ? { model: safeModel } : {}),
      });
      res.json({ verification });
    } catch (error) {
      const { status, message } = formatGeminiError(error);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/search/benchmark', requireAuth, async (req: AuthRequest, res) => {
    try {
      const rawConfig = (req.body?.config || req.body) as Partial<SearchRunConfig> | undefined;
      if (!rawConfig || !rawConfig.prompt?.trim()) {
        return res.status(400).json({ error: 'A non-empty prompt is required inside config to run a stage benchmark.' });
      }

      const mode: ToolResponseMode =
        req.body?.responseMode === 'full' || req.query.responseMode === 'full' ? 'full' : 'compact';
      const benchmark = await runStageBenchmark(rawConfig);

      if (mode === 'compact') {
        const { run: _omitRun, ...compactBenchmark } = benchmark;
        return res.json({
          responseMode: 'compact',
          ...compactBenchmark,
        });
      }

      res.json({
        responseMode: 'full',
        ...benchmark,
      });
    } catch (error) {
      const { status, message } = formatGeminiError(error);
      res.status(status).json({ error: message });
    }
  });

  // =========================================================================
  // Repeatable Standards Benchmark Suites (RAGAS / LegalBench / AGLC4)
  // =========================================================================
  app.get('/api/benchmarks/suites', requireAuth, (_req, res) => {
    res.json({ suites: BENCHMARK_SUITES });
  });

  app.get('/api/benchmarks/runs', requireAuth, async (req: AuthRequest, res) => {
    try {
      const principal = resolveWorkspacePrincipal(req, 'ui:standards-benchmark');
      if (!principal) {
        return res.status(401).json({ error: 'Unauthorized: Sign-in required to load benchmark runs.' });
      }
      const limit = req.query.limit ? Number(req.query.limit) : 40;
      const rows = await listBenchmarkRuns(
        principal.uid,
        Number.isFinite(limit) ? limit : 40
      );
      const runs: BenchmarkRunRecord[] = rows.map((r) => ({
        id: r.id,
        suiteId: r.suiteId as BenchmarkSuiteId,
        suiteName: r.suiteName,
        standardReference: r.standardReference,
        label: r.label,
        createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
        configFingerprint: r.configFingerprint,
        searchModel: r.searchModel,
        extractionModel: r.extractionModel,
        auditingModel: r.auditingModel,
        searchDepth: r.searchDepth === 'fanout' ? 'fanout' : 'single',
        strictDomains: Boolean(r.strictDomains),
        overallScore: r.overallScore,
        stageScores: r.stageScoresJson as BenchmarkStageScoresSummary,
        dimensionScores: r.dimensionScoresJson as BenchmarkDimensionScores,
        totalDurationMs: r.totalDurationMs,
        totalTokens: r.totalTokens,
        caseCount: Array.isArray(r.casesJson) ? r.casesJson.length : 0,
        cases: (Array.isArray(r.casesJson) ? r.casesJson : []) as BenchmarkCaseRunResult[],
      }));
      res.json({ runs });
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Failed to load benchmark runs.' });
    }
  });

  app.post('/api/benchmarks/run', requireAuth, async (req: AuthRequest, res) => {
    try {
      const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? req.body
        : {}) as Record<string, any>;

      const rawSuite = typeof body.suiteId === 'string' && body.suiteId.trim()
        ? body.suiteId.trim()
        : typeof body.suite === 'string'
        ? body.suite.trim()
        : '';
      const suite = getBenchmarkSuiteById(rawSuite);
      if (!suite) {
        return res.status(400).json({
          error: `Invalid suiteId. Available suites: ${BENCHMARK_SUITES.map((s) => s.id).join(', ')}`,
        });
      }

      const caseIds = Array.isArray(body.caseIds)
        ? body.caseIds.map(String).filter(Boolean)
        : undefined;
      const model = VALID_SEARCH_MODELS.includes(body.model as SearchModelId)
        ? (body.model as SearchModelId)
        : undefined;
      const extractionModel = VALID_ANALYSIS_MODELS.includes(body.extractionModel as AnalysisModelId)
        ? (body.extractionModel as AnalysisModelId)
        : undefined;
      const auditingModel = VALID_ANALYSIS_MODELS.includes(body.auditingModel as AnalysisModelId)
        ? (body.auditingModel as AnalysisModelId)
        : undefined;
      const searchDepth = body.searchDepth === 'fanout' ? 'fanout' : 'single';
      const strictDomains = typeof body.strictDomains === 'boolean' ? body.strictDomains : true;
      const label = typeof body.label === 'string' ? body.label.trim().slice(0, 80) : undefined;

      const benchmark = await runStandardsBenchmarkSuite({
        suiteId: suite.id,
        caseIds,
        label,
        model,
        extractionModel,
        auditingModel,
        searchDepth,
        strictDomains,
      });

      let persisted = false;
      if (isDatabaseConfigured()) {
        try {
          const principal = req.user || getMachineUserIdentity('api:standards-benchmark');
          await saveBenchmarkRun({
            id: benchmark.id,
            user: principal,
            suiteId: benchmark.suiteId,
            suiteName: benchmark.suiteName,
            standardReference: benchmark.standardReference,
            label: benchmark.label,
            configFingerprint: benchmark.configFingerprint,
            searchModel: benchmark.searchModel,
            extractionModel: benchmark.extractionModel,
            auditingModel: benchmark.auditingModel,
            searchDepth: benchmark.searchDepth,
            strictDomains: benchmark.strictDomains,
            overallScore: benchmark.overallScore,
            stageScoresJson: benchmark.stageScores,
            dimensionScoresJson: benchmark.dimensionScores,
            casesJson: benchmark.cases,
            totalDurationMs: benchmark.totalDurationMs,
            totalTokens: benchmark.totalTokens,
          });
          persisted = true;
        } catch (dbErr) {
          console.error('Non-fatal Postgres benchmark persistence warning:', dbErr);
        }
      }

      res.json({ benchmark, persisted });
    } catch (error) {
      const { status, message } = formatGeminiError(error);
      res.status(status).json({ error: message });
    }
  });

  app.delete('/api/benchmarks/runs/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const principal = resolveWorkspacePrincipal(req, 'ui:standards-benchmark');
      if (!principal) {
        return res.status(401).json({ error: 'Unauthorized: Sign-in required to delete benchmark runs.' });
      }
      const id = String(req.params.id || '').trim();
      if (!id) return res.status(400).json({ error: 'Missing benchmark run ID.' });
      await deleteBenchmarkRun(id, principal.uid);
      res.json({ deleted: true });
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Failed to delete benchmark run.' });
    }
  });

  // Machine-callable LLM Tool Execution Endpoint (Dialogflow CX / Vertex AI / MCP friendly)
  app.post('/api/tools/execute', requireAuth, async (req: AuthRequest, res) => {
    try {
      const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? req.body
        : {}) as Record<string, any>;
      const baseConfig = body.baseConfig;
      const bodyResponseMode = body.responseMode;
      // Support both { arguments: { query, ... } } and flat { query, ... } tool payloads
      const toolArgs =
        body.arguments && typeof body.arguments === 'object' && !Array.isArray(body.arguments)
          ? body.arguments
          : typeof body.query === 'string'
          ? body
          : null;

      if (!toolArgs || typeof toolArgs !== 'object' || Array.isArray(toolArgs)) {
        return res.status(400).json({ error: 'Tool arguments object (or top-level query) is required.' });
      }

      // Fast, Dialogflow-timeout-safe defaults (<15s) for standalone external agent tool calls;
      // callers can still override model, extractionModel, auditingModel, or stages explicitly.
      const standaloneToolDefaults: SearchRunConfig = {
        ...createDefaultConfig(),
        toolName: 'gemini_grounded_search',
        toolDescription: 'Execute a grounded Google Search returning verified structured JSON.',
        prompt: String(toolArgs.query || ''),
        variables: {},
        systemInstruction: 'Return accurate, citation-backed findings grounded strictly in retrieved sources.',
        model: 'gemini-3.1-flash-lite',
        extractionModel: 'gemini-3.1-flash-lite',
        auditingModel: 'gemini-3.1-flash-lite',
        stages: {
          structuredExtraction: true,
          epistemicAudit: false,
          terminologyDiscovery: false,
          followUpGeneration: false,
        },
        recencyWindow: 'any',
        rubricCriteria: [],
        responseSchema: {
          type: 'object',
          properties: {
            answer: { type: 'string', description: 'Direct grounded answer' },
            keyFindings: { type: 'array', items: { type: 'string' }, description: 'Verified findings' },
          },
          required: ['answer', 'keyFindings'],
        },
      };

      const mergedBase = mergeSearchRunConfig(baseConfig, standaloneToolDefaults);

      const RESERVED_TOOL_KEYS = new Set([
        'query',
        'depth',
        'recencyWindow',
        'requiredDomains',
        'excludedDomains',
        'strictDomains',
        'strictCitations',
        'seedUrls',
        'model',
        'extractionModel',
        'auditingModel',
        'stages',
        'thinkingLevel',
        'schemaStrategy',
        'enableGoogleSearch',
        'enableUrlContext',
        'customApi',
        'responseMode',
      ]);

      const mergedVariables: Record<string, string> = { ...(mergedBase.variables || {}) };
      for (const [k, v] of Object.entries(toolArgs)) {
        if (
          !RESERVED_TOOL_KEYS.has(k) &&
          (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
        ) {
          mergedVariables[k] = String(v);
        }
      }

      const effectiveConfig = mergeSearchRunConfig(
        {
          prompt:
            typeof toolArgs.query === 'string' && toolArgs.query.trim()
              ? toolArgs.query.trim()
              : mergedBase.prompt,
          variables: mergedVariables,
          ...(toolArgs.model && VALID_SEARCH_MODELS.includes(toolArgs.model as SearchModelId)
            ? { model: toolArgs.model as SearchModelId }
            : {}),
          ...(toolArgs.extractionModel &&
          VALID_ANALYSIS_MODELS.includes(toolArgs.extractionModel as AnalysisModelId)
            ? { extractionModel: toolArgs.extractionModel as AnalysisModelId }
            : {}),
          ...(toolArgs.auditingModel &&
          VALID_ANALYSIS_MODELS.includes(toolArgs.auditingModel as AnalysisModelId)
            ? { auditingModel: toolArgs.auditingModel as AnalysisModelId }
            : {}),
          ...(toolArgs.stages && typeof toolArgs.stages === 'object'
            ? { stages: toolArgs.stages }
            : {}),
          ...(toolArgs.thinkingLevel ? { thinkingLevel: toolArgs.thinkingLevel } : {}),
          ...(toolArgs.schemaStrategy === 'native' || toolArgs.schemaStrategy === 'two-stage'
            ? { schemaStrategy: toolArgs.schemaStrategy }
            : {}),
          ...(typeof toolArgs.enableGoogleSearch === 'boolean'
            ? { enableGoogleSearch: toolArgs.enableGoogleSearch }
            : {}),
          ...(toolArgs.customApi && typeof toolArgs.customApi === 'object'
            ? { customApi: toolArgs.customApi }
            : {}),
          searchDepth:
            toolArgs.depth === 'fanout'
              ? 'fanout'
              : toolArgs.depth === 'single'
              ? 'single'
              : mergedBase.searchDepth,
          recencyWindow: toolArgs.recencyWindow || mergedBase.recencyWindow,
          allowedDomains: Array.isArray(toolArgs.requiredDomains)
            ? toolArgs.requiredDomains.map(String)
            : mergedBase.allowedDomains,
          blockedDomains: Array.isArray(toolArgs.excludedDomains)
            ? toolArgs.excludedDomains.map(String)
            : mergedBase.blockedDomains,
          strictDomains:
            typeof toolArgs.strictDomains === 'boolean'
              ? toolArgs.strictDomains
              : mergedBase.strictDomains,
          strictCitations:
            typeof toolArgs.strictCitations === 'boolean'
              ? toolArgs.strictCitations
              : mergedBase.strictCitations,
          seedUrls: Array.isArray(toolArgs.seedUrls)
            ? toolArgs.seedUrls.map(String)
            : mergedBase.seedUrls,
          enableUrlContext:
            typeof toolArgs.enableUrlContext === 'boolean'
              ? toolArgs.enableUrlContext
              : (Array.isArray(toolArgs.seedUrls) && toolArgs.seedUrls.length > 0) ||
                mergedBase.enableUrlContext,
        },
        mergedBase
      );

      if (!effectiveConfig.prompt?.trim()) {
        return res.status(400).json({ error: 'A non-empty query or baseConfig.prompt is required.' });
      }
      const seedCheck = validateSeedUrlsList(effectiveConfig.seedUrls);
      if (!seedCheck.ok) {
        return res.status(400).json({ error: seedCheck.error });
      }
      effectiveConfig.seedUrls = seedCheck.urls;

      const record = await executeGroundedSearch(effectiveConfig, {
        titleOverride: `[Tool Call] ${effectiveConfig.toolName}: ${interpolatePrompt(
          effectiveConfig.prompt,
          effectiveConfig.variables
        ).slice(0, 56)}`,
      });

      const persisted = await persistRunForRequest(req, record, {
        fallbackLabel: 'api:tools-execute',
      });

      const rawMode =
        bodyResponseMode ?? toolArgs.responseMode ?? (req.query.responseMode as string | undefined);
      const mode: ToolResponseMode = rawMode === 'full' ? 'full' : 'compact';

      if (mode === 'compact') {
        return res.json({
          responseMode: 'compact',
          persisted,
          runId: record.id,
          llmEnvelope: record.llmEnvelope,
          discoveries: record.discoveries,
          resolvedCitations: record.resolvedCitations || [],
          groundingIntegrity: record.groundingIntegrity,
          stageMetrics: record.stageMetrics,
          tokenEstimates: record.tokenEstimates,
        });
      }

      res.json({
        responseMode: 'full',
        persisted,
        runId: record.id,
        llmEnvelope: record.llmEnvelope,
        discoveries: record.discoveries,
        resolvedCitations: record.resolvedCitations || [],
        groundingIntegrity: record.groundingIntegrity,
        stageMetrics: record.stageMetrics,
        tokenEstimates: record.tokenEstimates,
        run: record,
      });
    } catch (error) {
      const { status, message } = formatGeminiError(error);
      res.status(status).json({ error: message });
    }
  });

  // =========================================================================
  // Deep Research Background Agent (Interactions API — Postgres Persisted)
  // =========================================================================
  app.get('/api/research', requireAuth, async (req: AuthRequest, res) => {
    try {
      const principal = resolveWorkspacePrincipal(req, 'ui:deep-research');
      if (!principal) {
        return res.status(401).json({ error: 'Unauthorized: Sign-in required to load Deep Research jobs.' });
      }
      const limit = req.query.limit ? Number(req.query.limit) : 50;
      const jobs = await listDeepResearchJobs(principal.uid, Number.isFinite(limit) ? limit : 50);
      res.json({ jobs });
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Failed to load Deep Research jobs.' });
    }
  });

  app.post('/api/research/start', requireAuth, async (req: AuthRequest, res) => {
    try {
      const rawConfig = req.body?.config as Partial<SearchRunConfig> | undefined;
      if (!rawConfig || !rawConfig.prompt?.trim()) {
        return res.status(400).json({ error: 'A search prompt is required for Deep Research.' });
      }

      const config = mergeSearchRunConfig(rawConfig);
      const ai = getDeepResearchGeminiClient();
      const resolvedPrompt = interpolatePrompt(config.prompt, config.variables || {});
      const directives: string[] = [resolvedPrompt];
      if (config.allowedDomains.length > 0) {
        directives.push(
          config.strictDomains
            ? `HARD DOMAIN FILTER: Restrict searches using (${config.allowedDomains.map((d) => `site:${d}`).join(' OR ')}).`
            : `Prioritize sources from: ${config.allowedDomains.join(', ')}`
        );
      }
      if (config.blockedDomains.length > 0) {
        directives.push(
          config.strictDomains
            ? `HARD DOMAIN EXCLUSION: Append ${config.blockedDomains.map((d) => `-site:${d}`).join(' ')} to every search query.`
            : `Exclude sources from: ${config.blockedDomains.join(', ')}`
        );
      }
      if (config.rubricCriteria.length > 0) {
        directives.push(`Follow these criteria:\n${config.rubricCriteria.map((c) => `- ${c}`).join('\n')}`);
      }

      const tools: Array<{ type: 'google_search' | 'url_context' }> = [];
      if (config.enableGoogleSearch) tools.push({ type: 'google_search' });
      if (config.enableUrlContext) tools.push({ type: 'url_context' });

      const requestPayload: Record<string, unknown> = {
        agent: 'deep-research-preview-04-2026',
        input: directives.join('\n\n'),
        background: true,
        agent_config: {
          type: 'deep-research',
          thinking_summaries: 'auto',
        },
        ...(tools.length > 0 ? { tools } : {}),
      };

      const interaction = await ai.interactions.create(requestPayload as any);
      const principal = req.user || getMachineUserIdentity('api:deep-research');

      await createDeepResearchJob({
        id: interaction.id,
        user: principal,
        status: interaction.status || 'in_progress',
        resolvedPrompt,
        configJson: config,
        requestPayloadJson: requestPayload,
      });

      res.json({
        interactionId: interaction.id,
        status: interaction.status,
        persisted: isDatabaseConfigured(),
      });
    } catch (error) {
      const { status, message } = formatGeminiError(error);
      res.status(status).json({ error: message });
    }
  });

  app.get('/api/research/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const principal = resolveWorkspacePrincipal(req, 'ui:deep-research');
      if (!principal) {
        return res.status(401).json({ error: 'Unauthorized: Sign-in required to load Deep Research job.' });
      }
      const interactionId = String(req.params.id || '').trim();
      if (!interactionId) {
        return res.status(400).json({ error: 'Missing Deep Research interaction ID.' });
      }

      const job = await getDeepResearchJob(interactionId, principal.uid);
      if (!job) {
        return res.status(404).json({ error: 'Deep Research job not found in Postgres.' });
      }
      if (job.status === 'completed' && job.resultJson) {
        const cachedRecord = job.resultJson as SearchRunRecord;
        return res.json({
          status: 'completed',
          run: cachedRecord,
          steps: cachedRecord.deepResearchSteps || [],
        });
      }
      if (job.status === 'failed' || job.status === 'cancelled') {
        return res.status(500).json({
          status: job.status,
          error: job.errorMessage || 'Deep Research interaction failed.',
          steps: [],
        });
      }

      const ai = getDeepResearchGeminiClient();
      const interaction: any = await ai.interactions.get(interactionId);

      const liveSteps: Array<{ index: number; type: string; summary: string }> = [];
      const rawSteps: any[] = Array.isArray(interaction?.steps) ? interaction.steps : [];
      rawSteps.forEach((step, idx) => {
        if (step.type === 'thought') {
          const text = Array.isArray(step.summary)
            ? step.summary.map((c: any) => c.text || '').join('')
            : '';
          if (text) liveSteps.push({ index: idx, type: 'thought', summary: text.slice(0, 220) });
        } else if (step.type === 'google_search_call') {
          const q = step?.arguments?.query || JSON.stringify(step?.arguments || '');
          liveSteps.push({ index: idx, type: 'google_search_call', summary: String(q).slice(0, 180) });
        } else if (step.type === 'url_context_call') {
          const u = step?.arguments?.url || JSON.stringify(step?.arguments || '');
          liveSteps.push({ index: idx, type: 'url_context_call', summary: String(u).slice(0, 180) });
        } else if (step.type === 'model_output') {
          const text = (Array.isArray(step.content) ? step.content : [])
            .filter((c: any) => c.type === 'text' && c.text)
            .map((c: any) => c.text)
            .join('');
          if (text) liveSteps.push({ index: idx, type: 'model_output', summary: text.slice(0, 180) });
        }
      });

      if (interaction.status === 'failed' || interaction.status === 'cancelled') {
        const errMsg = interaction.error?.message || 'Deep Research interaction failed.';
        await updateDeepResearchJob(interactionId, {
          status: interaction.status,
          errorMessage: errMsg,
          completedAt: new Date(),
        });
        return res.status(500).json({
          status: interaction.status,
          error: errMsg,
          steps: liveSteps,
        });
      }

      if (interaction.status === 'completed') {
        const startedAtMs = job.startedAt instanceof Date ? job.startedAt.getTime() : Date.now();
        const record = await buildRunFromDeepResearch({
          interaction,
          config: mergeSearchRunConfig(job.configJson as Partial<SearchRunConfig>),
          resolvedPrompt: job.resolvedPrompt,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          requestPayload: job.requestPayloadJson,
        });

        await updateDeepResearchJob(interactionId, {
          status: 'completed',
          completedRunId: record.id,
          resultJson: record,
          completedAt: new Date(),
        });

        await persistRunForRequest(req, record, {
          executionModeOverride: 'deep-research',
          fallbackLabel: 'api:deep-research',
        });

        return res.json({ status: 'completed', run: record, steps: liveSteps });
      }

      if (interaction.status && interaction.status !== job.status) {
        await updateDeepResearchJob(interactionId, { status: String(interaction.status) });
      }

      res.json({
        status: interaction.status || 'in_progress',
        steps: liveSteps,
      });
    } catch (error) {
      const { status, message } = formatGeminiError(error);
      res.status(status).json({ error: message });
    }
  });

  // =========================================================================
  // Multi-Turn Gemini Chatbot Routes (with Cloud SQL persistence)
  // =========================================================================
  app.get('/api/chat/history', requireAuth, async (req: AuthRequest, res) => {
    try {
      const principal = resolveWorkspacePrincipal(req, 'ui:chat');
      if (!principal) {
        return res.status(401).json({ error: 'Unauthorized: Sign-in required to load chat history.' });
      }
      const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : undefined;
      const rows = await listChatMessagesForUser(principal.uid, sessionId);
      res.json({
        messages: rows.map((r) => ({
          id: String(r.id),
          sessionId: r.sessionId,
          role: r.role as 'user' | 'model',
          model: r.model as ChatModelId,
          systemInstruction: r.systemInstruction,
          content: r.content,
          createdAt: r.createdAt.toISOString(),
        })),
      });
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Failed to load chat history.' });
    }
  });

  app.delete('/api/chat/history/:sessionId', requireAuth, async (req: AuthRequest, res) => {
    try {
      const principal = resolveWorkspacePrincipal(req, 'ui:chat');
      if (!principal) {
        return res.status(401).json({ error: 'Unauthorized: Sign-in required to clear chat history.' });
      }
      const sessionId = String(req.params.sessionId || 'default');
      await clearChatSessionForUser(principal.uid, sessionId);
      res.json({ cleared: true });
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Failed to clear chat session.' });
    }
  });

  app.post('/api/chat/send', requireAuth, async (req: AuthRequest, res) => {
    try {
      const {
        sessionId = 'default',
        model = 'gemini-4-hydrogen',
        systemInstruction = 'You are an expert LLM search engineer and grounding analyst.',
        history = [],
        message,
        enableGoogleSearch = false,
        attachedRunSummary = '',
      } = req.body || {};

      if (!message || !String(message).trim()) {
        return res.status(400).json({ error: 'Chat message cannot be empty.' });
      }

      const allowedChatModels: ChatModelId[] = [
        'gemini-4-carbon',
        'gemini-4-neon',
        'gemini-4-hydrogen',
        'gemini-3.1-flash-lite',
      ];
      const safeModel: ChatModelId = allowedChatModels.includes(model) ? model : 'gemini-4-hydrogen';

      const fullSystemInstruction = attachedRunSummary
        ? `${systemInstruction}\n\nActive Grounding Lab Search Run Context:\n${attachedRunSummary}`
        : systemInstruction;

      const ai = getGeminiClient();
      const normalizedHistory = Array.isArray(history)
        ? history
            .filter((h: any) => h && (h.role === 'user' || h.role === 'model') && typeof h.content === 'string')
            .map((h: any) => ({
              role: h.role,
              parts: [{ text: h.content }],
            }))
        : [];

      const chat = ai.chats.create({
        model: safeModel,
        history: normalizedHistory,
        config: {
          systemInstruction: fullSystemInstruction,
          ...(enableGoogleSearch ? { tools: [{ googleSearch: {} }] } : {}),
        },
      });

      const response = await chat.sendMessage({ message: String(message).trim() });
      const replyText = response.text ?? '';
      const gm = response.candidates?.[0]?.groundingMetadata;
      const executedQueries = Array.isArray(gm?.webSearchQueries)
        ? gm.webSearchQueries.map(String)
        : [];
      const sources = (Array.isArray(gm?.groundingChunks) ? gm.groundingChunks : [])
        .map((c: any) => ({
          title: c?.web?.title || c?.web?.uri || 'Source',
          uri: c?.web?.uri || '',
        }))
        .filter((s: { uri: string }) => Boolean(s.uri));

      const chatPrincipal = resolveWorkspacePrincipal(req, 'ui:chat');
      if (chatPrincipal && isDatabaseConfigured()) {
        try {
          await saveChatMessagesForUser(
            chatPrincipal.uid,
            chatPrincipal.email || 'machine@grounding-lab.local',
            chatPrincipal.name || null,
            String(sessionId),
            [
              {
                role: 'user',
                model: safeModel,
                systemInstruction: String(systemInstruction),
                content: String(message).trim(),
              },
              {
                role: 'model',
                model: safeModel,
                systemInstruction: String(systemInstruction),
                content: replyText,
              },
            ]
          );
        } catch (dbErr) {
          console.error('Non-fatal chat DB persistence warning:', dbErr);
        }
      }

      res.json({
        reply: replyText,
        model: safeModel,
        executedQueries,
        sources,
      });
    } catch (error) {
      const { status, message } = formatGeminiError(error);
      res.status(status).json({ error: message });
    }
  });

  // =========================================================================
  // Static / Vite Frontend Serving + HTTP + WebSocket Live API Bridge
  // =========================================================================
  const server = http.createServer(app);

  // WebSocket Server for Gemini Live API (gemini-3.8-live) on /ws/live
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', async (request, socket, head) => {
    const reqUrl = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    if (reqUrl.pathname !== '/ws/live') {
      socket.destroy();
      return;
    }
    if (!isAllowedWsOrigin(request.headers.origin, request.headers.host)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    const authResult = await authenticateUpgradeRequest(request);
    if (!authResult.ok) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', async (clientWs: WebSocket, request) => {
    const reqUrl = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    const voiceName = reqUrl.searchParams.get('voice') || 'Zephyr';
    const allowedVoices = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'];
    const safeVoice = allowedVoices.includes(voiceName) ? voiceName : 'Zephyr';

    let liveSession: any = null;
    let isConnected = false;

    const sendJson = (payload: unknown) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    clientWs.on('message', async (rawData) => {
      try {
        const msg = JSON.parse(rawData.toString());

        if (msg.type === 'start' && !isConnected) {
          const ai = getGeminiClient();
          const sysInst =
            typeof msg.systemInstruction === 'string' && msg.systemInstruction.trim()
              ? msg.systemInstruction.trim()
              : 'You are a concise, knowledgeable Gemini voice assistant inside Grounding Lab helping engineers inspect search results and design LLM search tools.';

          liveSession = await ai.live.connect({
            model: 'gemini-3.8-live',
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: safeVoice },
                },
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              systemInstruction: sysInst,
            },
            callbacks: {
              onopen: () => {
                isConnected = true;
                sendJson({ type: 'ready', voice: safeVoice, model: 'gemini-3.8-live' });
              },
              onmessage: (message: LiveServerMessage) => {
                const sc = message.serverContent;
                if (sc?.inputTranscription?.text) {
                  sendJson({ type: 'inputTranscript', text: sc.inputTranscription.text });
                }
                if (sc?.outputTranscription?.text) {
                  sendJson({ type: 'outputTranscript', text: sc.outputTranscription.text });
                }
                for (const part of sc?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    sendJson({ type: 'audio', data: part.inlineData.data });
                  }
                }
                if (sc?.interrupted) {
                  sendJson({ type: 'interrupted' });
                }
                if (sc?.turnComplete) {
                  sendJson({ type: 'turnComplete' });
                }
              },
              onerror: (e: any) => {
                sendJson({ type: 'error', message: e?.message || 'Live API session error.' });
              },
              onclose: () => {
                isConnected = false;
                sendJson({ type: 'closed' });
              },
            },
          });
          isConnected = true;
          sendJson({ type: 'ready', voice: safeVoice, model: 'gemini-3.8-live' });
        } else if (msg.type === 'audio' && liveSession && typeof msg.data === 'string') {
          liveSession.sendRealtimeInput({
            audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' },
          });
        } else if (msg.type === 'text' && liveSession && typeof msg.text === 'string') {
          liveSession.sendRealtimeInput({ text: msg.text });
        } else if (msg.type === 'stop' && liveSession) {
          try {
            liveSession.close();
          } catch {
            // ignore close error
          }
          liveSession = null;
          isConnected = false;
          sendJson({ type: 'closed' });
        }
      } catch (err) {
        const { message } = formatGeminiError(err);
        sendJson({ type: 'error', message });
      }
    });

    clientWs.on('close', () => {
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // ignore
        }
        liveSession = null;
      }
    });
  });

  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const listenHost = process.env.HOST ?? '127.0.0.1';
  server.listen(PORT, listenHost, () => {
    console.log(`Grounding Lab running at http://localhost:${PORT} (bound on ${listenHost}:${PORT})`);
    console.log(`  Health check : http://localhost:${PORT}/api/health`);
    console.log(`  MCP endpoint : http://localhost:${PORT}/mcp`);
    console.log(`  OpenAPI YAML : http://localhost:${PORT}/api/openapi.yaml`);
    console.log(`  Custom API   : http://localhost:${PORT}/api/custom-api/status`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
