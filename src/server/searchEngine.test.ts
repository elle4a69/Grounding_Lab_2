import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LEGAL_DISCOVERY_RESPONSE_SCHEMA,
  LEGAL_ELEMENT_SCHEMA,
  buildCleanAuslawSearchQuery,
  buildLegalDiscoveryPromptSections,
  buildSearchDirectives,
  normalizeElementList,
  normalizeLegalDiscoveryPayload,
  stripAuslawLeadsForSearchRetry,
} from './searchEngine.ts';
import { mergeSearchRunConfig } from '../lib/defaults.ts';
import {
  generateContentWithTimeout,
  resolveGeminiRequestTimeoutMs,
} from './gemini.ts';
import type { GoogleGenAI } from '@google/genai';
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
  assert.match(equitySections, /equitable rescission ab initio/i);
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
