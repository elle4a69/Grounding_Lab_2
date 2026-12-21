import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AuslawApiClient,
  checkAuslawHealth,
  resolveAuslawConfig,
  VERIFIED_AUSLAW_9025_ROUTES,
} from './auslawAdapter.ts';
import { detectLegalClaimType, executeLegalDiscovery } from './searchEngine.ts';
import { BENCHMARK_SUITES, getBenchmarkSuiteById } from './benchmarkSuite.ts';

test('VERIFIED_AUSLAW_9025_ROUTES matches exact OpenAPI 3.1.0 paths only', () => {
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.health, '/health');
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.casesSearch, '/api/cases/search');
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.jadeCase, '/api/jade/case/{article_id}');
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.jadeSearchAdvanced, '/api/jade/search/advanced');
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.jadeLeadingCases, '/api/jade/leading-cases');
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.jadeCoCitation, '/api/jade/co-citation');
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.citationsValidate, '/api/citations/validate');
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.citationsSearch, '/api/citations/search');
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.citationsCitingCases, '/api/citations/citing-cases');
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.citationsFormat, '/api/citations/format');
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.citationsPinpoint, '/api/citations/pinpoint');
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.fetchExcerpt, '/api/fetch/excerpt');
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.legislationSection, '/api/legislation/section');
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.extractSections, '/v1/extract-sections');
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.corpusSearch, '/api/corpus/search');
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.corpusDocument, '/api/corpus/documents/{document_id}');
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.secondarySearch, '/api/secondary/search');
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.corpusSecondarySearch, '/api/corpus/secondary/search');
  assert.equal(VERIFIED_AUSLAW_9025_ROUTES.researchV2Execute, '/api/research/v2/execute');
});

test('resolveAuslawConfig honors ALLOW_LOCAL_CUSTOM_API loopback policy, 60000ms timeout, and blocks cloud metadata IPs', () => {
  const prevAllow = process.env.ALLOW_LOCAL_CUSTOM_API;
  const prevTimeout = process.env.AUSLAW_API_TIMEOUT_MS;
  try {
    process.env.ALLOW_LOCAL_CUSTOM_API = 'true';
    process.env.AUSLAW_API_TIMEOUT_MS = '60000';
    const localCfg = resolveAuslawConfig('http://127.0.0.1:9025');
    assert.ok(localCfg);
    assert.equal(localCfg.baseUrl, 'http://127.0.0.1:9025');
    assert.equal(localCfg.timeoutMs, 60_000);

    const metadataCfg = resolveAuslawConfig('http://169.254.169.254/latest/meta-data');
    assert.equal(metadataCfg, null);

    process.env.ALLOW_LOCAL_CUSTOM_API = 'false';
    const blockedLoopback = resolveAuslawConfig('http://127.0.0.1:9025');
    assert.equal(blockedLoopback, null);
  } finally {
    if (prevAllow === undefined) delete process.env.ALLOW_LOCAL_CUSTOM_API;
    else process.env.ALLOW_LOCAL_CUSTOM_API = prevAllow;
    if (prevTimeout === undefined) delete process.env.AUSLAW_API_TIMEOUT_MS;
    else process.env.AUSLAW_API_TIMEOUT_MS = prevTimeout;
  }
});

test('detectLegalClaimType accurately classifies equity, common_law, statutory, and mixed queries', () => {
  assert.equal(
    detectLegalClaimType('What are the elements of Barnes v Addy knowing assistance and constructive trust?'),
    'equity'
  );
  assert.equal(
    detectLegalClaimType('What is the common law test for breach of contract and remoteness of damage?'),
    'common_law'
  );
  assert.equal(
    detectLegalClaimType('What are the remedies under s 236 of the Australian Consumer Law?'),
    'statutory'
  );
  assert.equal(
    detectLegalClaimType(
      'How does the Civil Liability Act 2002 (NSW) modify common law negligence and fiduciary claims?'
    ),
    'mixed'
  );
});

test('auslaw_common_law_equity benchmark suite is registered with all 5 required cases', () => {
  const suite = getBenchmarkSuiteById('auslaw_common_law_equity');
  assert.ok(suite);
  assert.equal(suite.cases.length, 5);
  assert.ok(BENCHMARK_SUITES.some((s) => s.id === 'auslaw_common_law_equity'));
});

test('executeLegalDiscovery fails closed cleanly when enableAuslawAdapter=true and :9025 is unreachable', async () => {
  const { discovery, run } = await executeLegalDiscovery({
    question: 'What are the elements of breach of fiduciary duty in NSW?',
    jurisdiction: 'nsw',
    claimType: 'equity',
    enableAuslawAdapter: true,
    auslawBaseUrlOverride: 'http://127.0.0.1:19999',
  });

  assert.equal(run.groundingIntegrity?.status, 'custom_api_failed');
  assert.equal(run.llmEnvelope.groundingStatus, 'grounding_failed');
  assert.equal(run.structuredOutput, null);
  assert.equal(run.llmEnvelope.structuredData, null);
  assert.equal(discovery.leadingAuthorities.length, 0);
  assert.equal(discovery.precedentLineage.length, 0);
  assert.equal(discovery.causesOfAction.length, 0);
  assert.equal(discovery.equitableInterests.length, 0);
  assert.ok(discovery.coverageGaps.length >= 1);
  assert.match(discovery.coverageGaps[0], /auslaw_adapter_unreachable/i);
  assert.equal(discovery.auslawAdapterStatus?.requestedExplicitly, true);
  assert.equal(discovery.auslawAdapterStatus?.reachable, false);
});

test('Live local AusLaw :9025 integration probe (mock-free; skips live calls cleanly if :9025 is offline)', async (t) => {
  const baseUrl = process.env.AUSLAW_API_BASE_URL || 'http://127.0.0.1:9025';
  const health = await checkAuslawHealth(baseUrl);

  if (!health.reachable) {
    assert.equal(health.ok, false);
    t.skip(`Local AusLaw API at ${baseUrl} is not running in this environment (${health.error || 'offline'}).`);
    return;
  }

  const client = new AuslawApiClient({ baseUrl, apiKey: process.env.AUSLAW_API_KEY, timeoutMs: 8000 });
  const searchRes = await client.searchCases({
    query: 'Farah Constructions Say-Dee',
    jurisdiction: 'cth',
    limit: 5,
    includeJade: true,
    federate_austlii: true,
  });
  assert.equal(searchRes.ok, true);
  assert.ok(Array.isArray(searchRes.data?.results));

  const valRes = await client.validateCitation('[2007] HCA 22', false);
  assert.equal(valRes.ok, true);
});
