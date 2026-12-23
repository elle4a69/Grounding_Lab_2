import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LEGAL_DISCOVERY_RESPONSE_SCHEMA,
  LEGAL_ELEMENT_SCHEMA,
  buildCleanAuslawSearchQuery,
  buildFocusedDoctrinalSearchQueries,
  buildLegalDiscoveryPromptSections,
  buildLegalDiscoveryResponseSchema,
  buildSearchDirectives,
  collectCitationEligibleStrings,
  isValidPreRetrievalLead,
  mergePreRetrievalLeadGroups,
  normalizeElementList,
  normalizeLegalDiscoveryPayload,
  sanitizeStatutorySectionTokens,
  stripAuslawLeadsForSearchRetry,
} from './searchEngine.ts';
import { mergeSearchRunConfig } from '../lib/defaults.ts';
import { ThinkingLevel, type GoogleGenAI } from '@google/genai';
import {
  generateContentWithTimeout,
  resolveGeminiRequestTimeoutMs,
  resolveThinkingConfig,
} from './gemini.ts';
import type { AustralianJurisdictionCode } from '../types/search.ts';

test('buildCleanAuslawSearchQuery strips prompt boilerplate and extracts concise legal/factual + statute/jurisdiction cues', () => {
  const rawPrompt = [
    'Conduct Australian legal discovery for the following research question:',
    'Research Question: Whether a director breached statutory duties under Corporations Act 2001 (Cth) s 180(1) and s 9-5 GST liability in NSW.',
    'Extract strictly grounded causesOfAction[], ELM-### elements, standardOfProof briginshaw_s140_2, and return JSON.',
  ].join('\n');

  const cleaned = buildCleanAuslawSearchQuery(
    rawPrompt,
    'Insolvent trading and uncommercial transaction in NSW Supreme Court.',
    'statutory'
  );

  assert.ok(!/conduct\s+australian\s+legal\s+discovery/i.test(cleaned));
  assert.ok(!/causesOfAction|ELM-###|briginshaw_s140_2|return JSON/i.test(cleaned));
  assert.match(cleaned, /Corporations Act 2001/i);
  assert.match(cleaned, /180\(1\)|9-5/);
  assert.match(cleaned, /Cth|NSW/i);
  assert.ok(cleaned.length <= 180);
});

test('buildCleanAuslawSearchQuery always includes factSummary keywords even when question is >= 12 chars', () => {
  const genericQuestion = 'Identify common law causes of action and defences available to the plaintiff.';
  const factSummary =
    'Subcontractor suffered pure economic loss from negligent geotechnical report causing foundation cracking in Brisbane.';

  const cleaned = buildCleanAuslawSearchQuery(genericQuestion, factSummary, 'common_law');

  assert.ok(genericQuestion.length >= 12);
  assert.match(cleaned, /Subcontractor/i);
  assert.match(cleaned, /economic/i);
  assert.match(cleaned, /geotechnical/i);
  assert.ok(cleaned.length <= 180);
});

test('buildLegalDiscoveryPromptSections is neutral across all 9 Australian jurisdictions without hardcoded case/statute priming', () => {
  const jurisdictions: AustralianJurisdictionCode[] = [
    'cth',
    'nsw',
    'vic',
    'qld',
    'wa',
    'sa',
    'tas',
    'act',
    'nt',
  ];

  for (const jur of jurisdictions) {
    const sections = buildLegalDiscoveryPromptSections({
      question: 'Unfair dismissal and adverse action claim by an employee.',
      claimType: 'mixed',
      jurisdictionCode: jur,
      jurisdictionDisplay: jur.toUpperCase(),
    });
    const combined = sections.join('\n');

    assert.ok(combined.includes(jur.toUpperCase()));
    assert.ok(!/Barnes v Addy/i.test(combined), `Unexpected Barnes v Addy priming for ${jur}`);
    assert.ok(!/Farah Constructions/i.test(combined), `Unexpected Farah priming for ${jur}`);
    assert.ok(!/Giumelli/i.test(combined), `Unexpected Giumelli priming for ${jur}`);
    assert.ok(!/Breen v Williams/i.test(combined), `Unexpected Breen v Williams priming for ${jur}`);
    assert.ok(!/ACL s 18/i.test(combined), `Unexpected ACL s 18 priming for ${jur}`);
  }
});

test('LEGAL_ELEMENT_SCHEMA requires causationAndRemotenessTest and supports optional candidate tracking fields', () => {
  const required = LEGAL_ELEMENT_SCHEMA.required as string[];
  assert.ok(required.includes('causationAndRemotenessTest'));

  const props = LEGAL_ELEMENT_SCHEMA.properties as Record<string, unknown>;
  assert.ok('causationAndRemotenessTest' in props);
  assert.ok('candidateElementId' in props);
  assert.ok('candidateDisposition' in props);

  const normalized = normalizeElementList(
    [
      {
        elementKey: 'ELM-001',
        label: 'Breach of duty of care',
        legalTest: 'Reasonable foreseeability and Shirt calculus',
        burdenOfProof: 'plaintiff',
        standardOfProof: 'balance_of_probabilities',
        requiredFactualPredicate: 'Failure to inspect scaffold',
        verifiedAuthorities: [],
        causationAndRemotenessTest: 'Factual causation (but-for) and scope of liability under Civil Liability Act',
        candidateElementId: 'CAND-42',
        candidateDisposition: 'retained',
      },
    ],
    'ELM'
  );

  assert.equal(normalized.length, 1);
  assert.equal(
    normalized[0].causationAndRemotenessTest,
    'Factual causation (but-for) and scope of liability under Civil Liability Act'
  );
  assert.equal(normalized[0].candidateElementId, 'CAND-42');
  assert.equal(normalized[0].candidateDisposition, 'retained');
});

test('buildCleanAuslawSearchQuery strips prompt-engineering words from prose tokens', () => {
  const q = 'Identify Australian equitable doctrines, remedies, and priorities for commercial lease dispute.';
  const cleaned = buildCleanAuslawSearchQuery(q, 'Tenant alleges unconscionable conduct in Melbourne.', 'equity');
  assert.ok(!/\b(?:identify|australian|equitable|doctrines|remedies|priorities)\b/i.test(cleaned));
  assert.match(cleaned, /commercial/i);
  assert.match(cleaned, /unconscionable/i);
});

test('buildLegalDiscoveryPromptSections enforces pillar purity, multi-jurisdiction context, and Australian accuracy guardrails', () => {
  const commonLawSections = buildLegalDiscoveryPromptSections({
    question: 'Breach of contract and negligent misstatement claim.',
    claimType: 'common_law',
    jurisdictionCode: 'vic',
    jurisdictionDisplay: 'Victoria',
    applicableJurisdictions: ['vic', 'cth'],
    jurisdictionProfile: { governingLaw: 'Victoria', forum: 'Supreme Court of Victoria' },
  }).join('\n');

  assert.match(commonLawSections, /FORBID emitting category: "statutory"/i);
  assert.match(commonLawSections, /Applicable Jurisdictions.*VIC, CTH/i);
  assert.match(commonLawSections, /Supreme Court of Victoria/i);
  assert.ok(!/Astley v Austrust|Wardley/i.test(commonLawSections));
  assert.match(commonLawSections, /strict contractual obligations/i);
  assert.match(commonLawSections, /actual, non-contingent loss/i);
  assert.match(commonLawSections, /briginshaw_s140_2/i);

  const equitySections = buildLegalDiscoveryPromptSections({
    question: 'Rescission for fraudulent inducement and fiduciary breach.',
    claimType: 'equity',
    jurisdictionCode: 'nsw',
    jurisdictionDisplay: 'New South Wales',
  }).join('\n');
  assert.match(equitySections, /PILLAR PURITY: Focus strictly on equitableInterests\[\]/i);
  assert.match(equitySections, /FORBID emitting category: "statutory"/i);
  assert.match(equitySections, /equitable rescission ab initio/i);
  assert.match(equitySections, /partial rescission/i);
  assert.match(equitySections, /restitutio in integrum/i);

  const statutorySections = buildLegalDiscoveryPromptSections({
    question: 'Misleading conduct and director involvement.',
    claimType: 'statutory',
    jurisdictionCode: 'cth',
    jurisdictionDisplay: 'Commonwealth',
  }).join('\n');
  assert.match(statutorySections, /primary & sibling prohibitions/i);
  assert.match(statutorySections, /accessorial\/involved liability/i);

  const eqProps = (LEGAL_DISCOVERY_RESPONSE_SCHEMA.properties as Record<string, { description?: string }>)
    .equitableInterests;
  assert.match(eqProps.description || '', /equitable rescission ab initio/i);
  assert.match(eqProps.description || '', /restitutio in integrum/i);
});

test('buildSearchDirectives appends mandatory googleSearch tool invocation directive when enableGoogleSearch is true', () => {
  const enabledCfg = mergeSearchRunConfig({
    prompt: 'Test legal discovery prompt',
    enableGoogleSearch: true,
    strictDomains: true,
    allowedDomains: ['jade.io'],
  });
  const withSearch = buildSearchDirectives(enabledCfg, 'Test legal discovery prompt');
  assert.match(
    withSearch,
    /MANDATORY TOOL INVOCATION: You MUST execute at least one googleSearch tool call on official sources before answering/i
  );

  const disabledCfg = mergeSearchRunConfig({
    prompt: 'Test legal discovery prompt',
    enableGoogleSearch: false,
  });
  const withoutSearch = buildSearchDirectives(disabledCfg, 'Test legal discovery prompt');
  assert.ok(!/MANDATORY TOOL INVOCATION/i.test(withoutSearch));
});

test('generateContentWithTimeout aborts stalled promise, retries once on timeout, and succeeds when retry resolves', async () => {
  let calls = 0;
  let firstSignalAborted = false;

  const fakeAi = {
    models: {
      generateContent: async (req: { config?: { abortSignal?: AbortSignal } }) => {
        calls += 1;
        if (calls === 1) {
          return await new Promise((_resolve, reject) => {
            req.config?.abortSignal?.addEventListener('abort', () => {
              firstSignalAborted = true;
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          });
        }
        return { text: 'ok-after-retry' };
      },
    },
  } as unknown as GoogleGenAI;

  const res = await generateContentWithTimeout(fakeAi, { model: 'gemini-3.1-flash-lite', contents: 'hi' }, 25, 10);
  assert.equal(calls, 2);
  assert.equal(firstSignalAborted, true);
  assert.equal(res.text, 'ok-after-retry');
});

test('generateContentWithTimeout fails closed when both attempts time out', async () => {
  let calls = 0;
  const fakeAi = {
    models: {
      generateContent: async () => {
        calls += 1;
        return await new Promise(() => {
          // Intentionally never resolves
        });
      },
    },
  } as unknown as GoogleGenAI;

  await assert.rejects(
    () => generateContentWithTimeout(fakeAi, { model: 'gemini-3.1-flash-lite', contents: 'hi' }, 20, 5),
    /timed out/i
  );
  assert.equal(calls, 2);
});

test('generateContentWithTimeout respects maxAttempts=1 without retrying and clamps <=0 to 1', async () => {
  let calls = 0;
  const fakeAi = {
    models: {
      generateContent: async () => {
        calls += 1;
        return await new Promise(() => {
          // Intentionally never resolves
        });
      },
    },
  } as unknown as GoogleGenAI;

  await assert.rejects(
    () => generateContentWithTimeout(fakeAi, { model: 'gemini-3.1-flash-lite', contents: 'hi' }, 20, 5, 1),
    /timed out/i
  );
  assert.equal(calls, 1);

  calls = 0;
  await assert.rejects(
    () => generateContentWithTimeout(fakeAi, { model: 'gemini-3.1-flash-lite', contents: 'hi' }, 20, 5, 0),
    /timed out/i
  );
  assert.equal(calls, 1);
});

test('stripAuslawLeadsForSearchRetry strips local AusLaw :9025 citator leads without altering original prompt or trailing directives', () => {
  const original = [
    'Research Question: Negligence claim with statutory overlay.',
    'Supplementary local AusLaw :9025 citator leads (you MUST still execute googleSearch queries on the allowed official domains to ground and verify doctrinal claims):\n- Case A [2020] HCA 1 — https://jade.io/article/1\n- Case B [2021] NSWCA 2 — https://jade.io/article/2',
    'Extract strictly grounded Australian legal doctrine.',
    'MANDATORY TOOL INVOCATION: You MUST execute at least one googleSearch tool call.',
  ].join('\n\n');

  const stripped = stripAuslawLeadsForSearchRetry(original);
  assert.ok(!/Supplementary local AusLaw :9025 citator leads/i.test(stripped));
  assert.ok(!/https:\/\/jade\.io\/article\/1/i.test(stripped));
  assert.match(stripped, /Research Question: Negligence claim/);
  assert.match(stripped, /Extract strictly grounded Australian legal doctrine/);
  assert.match(stripped, /MANDATORY TOOL INVOCATION/);
  // Original string remains untouched
  assert.match(original, /Supplementary local AusLaw :9025 citator leads/);
});

test('buildCleanAuslawSearchQuery strips role legends, redaction tags, and event/claim IDs while sampling across factSummary lines', () => {
  const factSummary = [
    'Party & Officer Role Legend: [APPLICANT] = Acme Pty Ltd; [RESPONDENT] = Zenith Corp; [OFFICER_1] = Jane Doe.',
    '',
    'EVT-001 [APPLICANT] executed franchise agreement with [RESPONDENT] in Melbourne.',
    'CTR-002 [OFFICER_1] misrepresented turnover projections in exhibit bundle.',
    'GAP-003 [WITNESS_1] confirmed insolvency and uncommercial transfer [REG_ID].',
  ].join('\n');

  const cleaned = buildCleanAuslawSearchQuery('Assess claims', factSummary, 'mixed');

  assert.ok(!/Legend|APPLICANT|RESPONDENT|OFFICER_1|WITNESS_1|REG_ID|EVT-001|CTR-002|GAP-003/i.test(cleaned));
  assert.match(cleaned, /franchise/i);
  assert.match(cleaned, /misrepresented|turnover/i);
  assert.match(cleaned, /insolvency|uncommercial/i);
  assert.ok(cleaned.length <= 180);
});

test('resolveGeminiRequestTimeoutMs defaults to 180000ms, clamps to [10000, 360000], and rejects invalid/non-positive values', () => {
  assert.equal(resolveGeminiRequestTimeoutMs(undefined), 180_000);
  assert.equal(resolveGeminiRequestTimeoutMs(''), 180_000);
  assert.equal(resolveGeminiRequestTimeoutMs('   '), 180_000);
  assert.equal(resolveGeminiRequestTimeoutMs('abc'), 180_000);
  assert.equal(resolveGeminiRequestTimeoutMs('-10'), 180_000);
  assert.equal(resolveGeminiRequestTimeoutMs('0'), 180_000);
  assert.equal(resolveGeminiRequestTimeoutMs('5000'), 10_000);
  assert.equal(resolveGeminiRequestTimeoutMs('500000'), 360_000);
  assert.equal(resolveGeminiRequestTimeoutMs('240000'), 240_000);
});

test('normalizeLegalDiscoveryPayload preserves quantifiedLedgerApplication and strips Unverified placeholders', () => {
  const normalized = normalizeLegalDiscoveryPayload(
    {
      legalTerms: ['Unverified in retrieved sources', 'equitable rescission'],
      leadingAuthorities: [
        { caseName: 'Unverified in retrieved sources', neutralCitation: 'Unverified in retrieved sources' },
        { caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd', neutralCitation: '[2007] HCA 22' },
      ],
      remediesAndPriorities: [
        {
          remedy: 'Equitable compensation',
          nature: 'personal',
          statuteOrEquityBasis: 'Exclusive equitable jurisdiction',
          quantifiedLedgerApplication: '$120,000 withheld milestone plus 10% GST adjustment',
        },
      ],
    },
    {
      id: 'run-1',
      createdAt: '2026-01-01T00:00:00.000Z',
      title: 'Test',
      status: 'completed',
      config: mergeSearchRunConfig({}),
      answerText: '',
      sources: [],
      resolvedCitations: [],
      executedQueries: [],
      warnings: [],
      stageMetrics: [],
      discoveries: { terminology: [], legislation: [], statutoryLineage: [], doctrines: [], defencesAndExceptions: [], limitationPeriods: [] },
      epistemic: {
        confidence: 'medium',
        confidenceRationale: 'Test',
        coverageGaps: [],
        conflicts: [],
        dataFreshness: { newestDate: '2026-01-01', oldestDate: '2026-01-01', summary: 'Test' },
      },
    } as never,
    {
      jurisdictionCode: 'nsw',
      claimType: 'equity',
    }
  );

  assert.deepEqual(normalized.legalTerms, ['equitable rescission']);
  assert.equal(normalized.leadingAuthorities.length, 1);
  assert.equal(normalized.leadingAuthorities[0].neutralCitation, '[2007] HCA 22');
  assert.equal(
    normalized.remediesAndPriorities[0].quantifiedLedgerApplication,
    '$120,000 withheld milestone plus 10% GST adjustment'
  );
  const remProps = (
    LEGAL_DISCOVERY_RESPONSE_SCHEMA.properties as Record<string, { items: { properties: Record<string, unknown> } }>
  ).remediesAndPriorities.items.properties;
  assert.ok('quantifiedLedgerApplication' in remProps);
});

test('buildCleanAuslawSearchQuery preserves parenthetical Act cues and buildLegalDiscoveryPromptSections enforces Wave 4 rules', () => {
  const q = buildCleanAuslawSearchQuery(
    'Obligations under Personal Property Securities (Consequential Amendments) Act 2009 (Cth) s 10.',
    undefined,
    'statutory'
  );
  assert.match(q, /\(Consequential/);
  assert.match(q, /2009/);
  assert.match(q, /s 10/);
  assert.match(q, /Cth/);

  const sections = buildLegalDiscoveryPromptSections({
    question: 'Assess remedies and statutory overlays.',
    claimType: 'mixed',
    jurisdictionCode: 'nsw',
    jurisdictionDisplay: 'New South Wales',
  }).join('\n');
  assert.match(sections, /quantifiedLedgerApplication/);
  assert.match(sections, /NEVER pad unrelated doctrines/);
  assert.match(sections, /NEVER emit "Unverified in retrieved sources"/);
});

test('buildLegalDiscoveryResponseSchema dynamically requires quantifiedLedgerApplication when factSummary has monetary cues without mutating module constant', () => {
  const baseRequired = (
    LEGAL_DISCOVERY_RESPONSE_SCHEMA.properties as Record<string, { items: { required: string[] } }>
  ).remediesAndPriorities.items.required;
  assert.ok(!baseRequired.includes('quantifiedLedgerApplication'));

  const withDollar = buildLegalDiscoveryResponseSchema(
    'Contractor withheld $150,000 milestone invoice plus 10% GST and pre-judgment interest.'
  );
  const withDollarReq = (
    withDollar.properties as Record<string, { items: { required: string[] } }>
  ).remediesAndPriorities.items.required;
  assert.ok(withDollarReq.includes('quantifiedLedgerApplication'));

  const withKeyword = buildLegalDiscoveryResponseSchema(
    'Plaintiff claims principal sum and damages for breach.'
  );
  const withKeywordReq = (
    withKeyword.properties as Record<string, { items: { required: string[] } }>
  ).remediesAndPriorities.items.required;
  assert.ok(withKeywordReq.includes('quantifiedLedgerApplication'));

  const nonMonetary = buildLegalDiscoveryResponseSchema(
    'Declaratory relief regarding boundary easement over rural land.'
  );
  const nonMonetaryReq = (
    nonMonetary.properties as Record<string, { items: { required: string[] } }>
  ).remediesAndPriorities.items.required;
  assert.ok(!nonMonetaryReq.includes('quantifiedLedgerApplication'));

  // Module-level constant MUST remain unmutated
  assert.ok(!baseRequired.includes('quantifiedLedgerApplication'));

  // Prompt guidance addresses both monetary reconciliation and non-monetary remedies
  const sections = buildLegalDiscoveryPromptSections({
    question: 'Assess remedies.',
    claimType: 'mixed',
    jurisdictionCode: 'vic',
    jurisdictionDisplay: 'Victoria',
  }).join('\n');
  assert.match(sections, /Not applicable — non-monetary relief/);
});

test('buildFocusedDoctrinalSearchQueries selects 2-4 focused 3-5-word doctrinal queries per pillar and falls back to primarySearchQuery when no cues fire', () => {
  const clQueries = buildFocusedDoctrinalSearchQueries(
    'Assess common law claims.',
    'Supplier gave an oral assurance creating a collateral warranty, breached milestone terms causing consequential loss, and made a fraudulent misrepresentation.',
    'common_law'
  );
  assert.ok(clQueries.length >= 2 && clQueries.length <= 4);
  for (const q of clQueries) {
    const wordCount = q.trim().split(/\s+/).length;
    assert.ok(wordCount >= 3 && wordCount <= 5, `Expected 3-5 words, got: "${q}"`);
  }
  assert.ok(clQueries.some((q) => /collateral warranty/i.test(q)));
  assert.ok(clQueries.some((q) => /deceit/i.test(q)));

  const eqQueries = buildFocusedDoctrinalSearchQueries(
    'Assess equitable claims.',
    'Claimant seeks rescission ab initio for fraudulent inducement, fiduciary account of profits, and faces a laches defence.',
    'equity'
  );
  assert.ok(eqQueries.length >= 2 && eqQueries.length <= 4);
  assert.ok(eqQueries.some((q) => /equitable rescission/i.test(q)));
  assert.ok(eqQueries.some((q) => /fiduciary duty/i.test(q)));

  const statQueries = buildFocusedDoctrinalSearchQueries(
    'Assess statutory claims.',
    'Company engaged in misleading and deceptive conduct in trade or commerce, director was involved in the contravention, and GST adjustment arose.',
    'statutory'
  );
  assert.ok(statQueries.length >= 2 && statQueries.length <= 4);
  assert.ok(statQueries.some((q) => /misleading deceptive/i.test(q)));
  assert.ok(statQueries.some((q) => /accessorial liability/i.test(q)));

  // Fallback to primarySearchQuery when no doctrine cues fire
  const fallbackQueries = buildFocusedDoctrinalSearchQueries(
    'Assess unusual maritime salvage custom in Hobart.',
    'Vessel drifted off Bruny Island.',
    'common_law'
  );
  assert.equal(fallbackQueries.length, 1);
  assert.match(fallbackQueries[0], /maritime|salvage|Bruny/i);
});

test('mergePreRetrievalLeadGroups enforces 32-source cap and prevents earlier non-doctrinal leads from starving doctrinal query groups', () => {
  const nonDoctrinal = [
    Array.from({ length: 24 }, (_, i) => ({ url: `https://jade.io/article/stat-${i}`, group: 'stat' })),
  ];
  const doctrinal = [
    Array.from({ length: 5 }, (_, i) => ({ url: `https://jade.io/article/doc0-${i}`, group: 'doc0' })),
    Array.from({ length: 5 }, (_, i) => ({ url: `https://jade.io/article/doc1-${i}`, group: 'doc1' })),
    Array.from({ length: 5 }, (_, i) => ({ url: `https://jade.io/article/doc2-${i}`, group: 'doc2' })),
    Array.from({ length: 5 }, (_, i) => ({ url: `https://jade.io/article/doc3-${i}`, group: 'doc3' })),
  ];

  const merged = mergePreRetrievalLeadGroups(nonDoctrinal, doctrinal, 32, 4);
  assert.equal(merged.length, 32);

  // Every doctrinal group contributes 3 leads without being starved by the 24 non-doctrinal leads
  for (const g of ['doc0', 'doc1', 'doc2', 'doc3']) {
    const count = merged.filter((m) => m.group === g).length;
    assert.equal(count, 3, `Expected 3 leads from ${g}, got ${count}`);
  }
  assert.equal(merged.filter((m) => m.group === 'stat').length, 20);
});

test('sanitizeStatutorySectionTokens strips trailing commentary, rejects scratchpad prose, and preserves valid Australian statutory tokens', () => {
  const result = sanitizeStatutorySectionTokens([
    's 29(1) (goods/services representations regarding quality)',
    's 29(1)(a) (false representation)',
    'emit s 29',
    'not Schedule 2 — let\'s separate into main Act',
    'Schedule 2',
    'Part VIA',
    's 9-5',
    'r 14.28',
    'reg 5.1',
    's 18',
    'Schedule 2, s 18',
    'Unverified in retrieved sources',
    's 1234567890123456789012345678901234567',
  ]);

  assert.deepEqual(result, [
    's 29(1)',
    's 29(1)(a)',
    'Schedule 2',
    'Part VIA',
    's 9-5',
    'r 14.28',
    'reg 5.1',
    's 18',
    'Schedule 2, s 18',
  ]);

  const normalized = normalizeLegalDiscoveryPayload(
    {
      legislation: [
        {
          act: 'Competition and Consumer Act 2010 (Cth)',
          sections: ['s 29(1) (goods/services...)', 'emit s 18', 'Schedule 2'],
        },
      ],
      statutoryOverlays: [
        {
          act: 'Civil Liability Act 2002 (NSW)',
          jurisdiction: 'nsw',
          sections: ['Part 1A', 'not Part 2 — let\'s omit', 's 5B(1) (precautions)'],
          effectOnNonStatutoryClaim: 'Modifies duty and breach.',
        },
      ],
    },
    {
      id: 'run-sec-1',
      createdAt: '2026-01-01T00:00:00.000Z',
      title: 'Test',
      config: mergeSearchRunConfig({}),
      resolvedPrompt: '',
      groundedAnswerText: '',
      structuredOutput: null,
      executedQueries: [],
      sources: [],
      claimMappings: [],
      resolvedCitations: [],
      discoveries: { terminology: [], concepts: [], references: [] },
      epistemic: {
        confidence: 'medium',
        confidenceRationale: 'Test',
        coverageGaps: [],
        conflicts: [],
        dataFreshness: { newestDate: '2026-01-01', oldestDate: '2026-01-01', summary: 'Test' },
      },
      rubricAudit: [],
      recommendedSearches: [],
      rawApiCalls: [],
      llmEnvelope: {} as never,
      tokenEstimates: { compactLlmTokens: 0, fullDebugTokens: 0, savedPercent: 0 },
      durationMs: 0,
      configFingerprint: 'test',
    },
    { jurisdictionCode: 'nsw', claimType: 'mixed' }
  );

  assert.deepEqual(normalized.legislation[0].sections, ['s 29(1)', 'Schedule 2']);
  assert.deepEqual(normalized.statutoryOverlays[0].sections, ['Part 1A', 's 5B(1)']);
});

test('isValidPreRetrievalLead filters synthetic leads and malformed non-numeric jade.io article URLs', () => {
  assert.equal(
    isValidPreRetrievalLead({
      title: 'Synthetic Matter Fixture [2024] NSWSC 1',
      url: 'https://jade.io/article/123456',
    }),
    false
  );
  assert.equal(
    isValidPreRetrievalLead({
      title: 'Valid Case Name [2024] NSWSC 1',
      url: 'https://jade.io/article/not-numeric-slug',
    }),
    false
  );
  assert.equal(
    isValidPreRetrievalLead({
      title: 'Valid Case Name [2024] NSWSC 1',
      url: 'https://jade.io/article/987654',
    }),
    true
  );
  assert.equal(
    isValidPreRetrievalLead({
      title: 'Valid Case Name [2024] NSWSC 1',
      url: 'https://jade.io/article/987654?highlight=test',
    }),
    true
  );
  assert.equal(
    isValidPreRetrievalLead({
      title: 'Corporations Act 2001 (Cth)',
      url: 'https://www.legislation.gov.au/C2004A00818/latest/text',
    }),
    true
  );
  assert.equal(isValidPreRetrievalLead({ title: 'No URL', url: '' }), false);
});

test('collectCitationEligibleStrings omits coverageGaps, quarantinedCitations, and commentary while preserving doctrinal fields', () => {
  const strings = collectCitationEligibleStrings({
    leadingAuthorities: [{ caseName: 'Farah Constructions', neutralCitation: '[2007] HCA 22' }],
    coverageGaps: ['Unverified citation [2099] HCA 999 mentioned in gap note'],
    quarantinedCitations: [{ citation: '[2098] NSWCA 888', reason: 'not found' }],
    commentary: ['Excluded dicta [2097] VSC 777'],
    causesOfAction: [{ name: 'Breach of statutory duty', jurisdiction: 'cth' }],
  });

  const joined = strings.join(' ');
  assert.match(joined, /\[2007\] HCA 22/);
  assert.match(joined, /Breach of statutory duty/);
  assert.ok(!joined.includes('[2099] HCA 999'));
  assert.ok(!joined.includes('[2098] NSWCA 888'));
  assert.ok(!joined.includes('[2097] VSC 777'));
});

test('resolveThinkingConfig supports LOW for gemini-4-hydrogen and all supported analysis models', () => {
  const models = [
    'gemini-4-hydrogen',
    'gemini-4-neon',
    'gemini-4-carbon',
    'gemini-3.1-flash-lite',
  ] as const;

  for (const model of models) {
    assert.deepEqual(resolveThinkingConfig(model, 'LOW'), {
      thinkingLevel: ThinkingLevel.LOW,
    });
  }
});

test('buildLegalDiscoveryPromptSections requires disclaimers/exclusion clauses, rescission bars, officer accessorial liability, and strict-liability vs fault-based divergences', () => {
  const sections = buildLegalDiscoveryPromptSections({
    question: 'Misleading conduct, contractual disclaimer, rescission, and director involvement.',
    claimType: 'mixed',
    jurisdictionCode: 'nsw',
    jurisdictionDisplay: 'New South Wales',
  }).join('\n');

  assert.match(sections, /contractual disclaimer, entire-agreement, non-reliance, and exclusion clauses/i);
  assert.match(sections, /affirmation via continued performance\/use/i);
  assert.match(sections, /impossibility of restitutio in integrum/i);
  assert.match(sections, /pecuniary adjustments for installation\/retrofit\/use/i);
  assert.match(sections, /statutory accessorial \/ officer involvement liability/i);
  assert.match(sections, /statutory strict-liability vs fault-based or scienter UK\/US divergences/i);
});

test('buildLegalDiscoveryPromptSections enforces statutory ledger interaction, common_law collateral warranty, and equity fact-specific bars', () => {
  const statutorySections = buildLegalDiscoveryPromptSections({
    question: 'Statutory ancillary variation and voiding orders.',
    claimType: 'statutory',
    jurisdictionCode: 'cth',
    jurisdictionDisplay: 'Commonwealth of Australia',
  }).join('\n');
  assert.match(statutorySections, /discretionary statutory ancillary\/variation\/voiding remedies/i);
  assert.match(statutorySections, /quantifiedLedgerApplication MUST state the concrete interaction/i);

  const commonLawSections = buildLegalDiscoveryPromptSections({
    question: 'Pre-contractual assurances preceding a written commercial contract.',
    claimType: 'common_law',
    jurisdictionCode: 'vic',
    jurisdictionDisplay: 'Victoria',
  }).join('\n');
  assert.match(commonLawSections, /collateral contract \/ collateral warranty/i);
  assert.match(commonLawSections, /entire-agreement clauses/i);

  const equitySections = buildLegalDiscoveryPromptSections({
    question: 'Equitable rescission and bars.',
    claimType: 'equity',
    jurisdictionCode: 'nsw',
    jurisdictionDisplay: 'New South Wales',
  }).join('\n');
  assert.match(equitySections, /fact-specific evaluation of equitable (?:rescission )?bars/i);
  assert.match(equitySections, /verified authorities in keyAuthorities\[\]/i);
});

test('buildLegalDiscoveryPromptSections distinguishes collateral-warranty vs statutory disclaimer effect, requires rescission election, and generates doctrinal cues', () => {
  const sections = buildLegalDiscoveryPromptSections({
    question: 'Collateral warranty, entire-agreement clause, misleading conduct, accessorial liability, and rescission ab initio.',
    claimType: 'mixed',
    jurisdictionCode: 'vic',
    jurisdictionDisplay: 'Victoria',
  }).join('\n');

  assert.match(sections, /common-law collateral warranties/i);
  assert.match(sections, /inconsistency with the main contract or an entire-agreement clause may bar a collateral warranty/i);
  assert.match(sections, /statutory misleading-conduct prohibitions/i);
  assert.match(sections, /contracting out is void/i);
  assert.match(sections, /electionRequired must be true on damages remedies that are mutually exclusive with rescission ab initio/i);

  const clQueries = buildFocusedDoctrinalSearchQueries(
    'Assess collateral warranty and entire agreement clause inconsistency.',
    'Written contract contains an entire agreement and non-reliance clause.',
    'common_law'
  );
  assert.ok(clQueries.some((q) => /collateral contract inconsistency entire agreement/i.test(q)));

  const statQueries = buildFocusedDoctrinalSearchQueries(
    'Assess statutory misleading conduct, damages diminution, and accessorial liability.',
    'Director was involved in misleading conduct causing diminution in true value and damages.',
    'statutory'
  );
  assert.ok(statQueries.some((q) => /accessorial liability involved contravention/i.test(q)));
  assert.ok(statQueries.some((q) => /misleading conduct damages diminution value assessment/i.test(q)));
});

test('buildLegalDiscoveryPromptSections requires element-level verifiedAuthorities and generates deceit and partial rescission cues', () => {
  const sections = buildLegalDiscoveryPromptSections({
    question: 'Deceit, statutory misleading conduct, collateral warranty, and equitable rescission.',
    claimType: 'mixed',
    jurisdictionCode: 'nsw',
    jurisdictionDisplay: 'New South Wales',
  }).join('\n');

  assert.match(sections, /attach 1–3 verified authorities directly onto EVERY element's verifiedAuthorities\[\]/i);
  assert.match(sections, /do NOT leave verifiedAuthorities: \[\]/i);

  const deceitQueries = buildFocusedDoctrinalSearchQueries(
    'Assess tort of deceit and fraudulent misrepresentation.',
    'Defendant made representation with scienter causing damages.',
    'common_law'
  );
  assert.ok(deceitQueries.some((q) => /deceit fraudulent misrepresentation scienter damages/i.test(q)));

  const rescissionQueries = buildFocusedDoctrinalSearchQueries(
    'Assess equitable rescission and partial rescission.',
    'Plaintiff seeks restitutio in integrum after fraudulent inducement.',
    'equity'
  );
  assert.ok(
    rescissionQueries.some((q) => /equitable rescission restitutio in integrum partial rescission/i.test(q))
  );
});
