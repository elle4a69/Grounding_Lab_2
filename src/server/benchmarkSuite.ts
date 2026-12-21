import crypto from 'crypto';
import { createDefaultConfig, mergeSearchRunConfig } from '../lib/defaults.ts';
import { executeGroundedSearch, executeLegalDiscovery, resolveStageModels } from './searchEngine.ts';
import type {
  AnalysisModelId,
  BenchmarkCaseDefinition,
  BenchmarkCaseRunResult,
  BenchmarkCheckResult,
  BenchmarkDimensionScores,
  BenchmarkRunRecord,
  BenchmarkStageScoresSummary,
  BenchmarkSuiteDefinition,
  BenchmarkSuiteId,
  LegalDiscoveryPayload,
  SearchDepthMode,
  SearchModelId,
  SearchRunConfig,
  SearchRunRecord,
  StageScoreEntry,
} from '../types/search.ts';

export const BENCHMARK_SUITES: BenchmarkSuiteDefinition[] = [
  {
    id: 'auslaw_legal_discovery',
    name: 'Australian Legal Discovery & Citation Traps',
    standardReference: 'LegalBench / Stanford RegLab Hallucination + AGLC4',
    description:
      'Tests Stage-1 legal discovery across statutory lineage, defences, limitation periods, leading authorities, AGLC4 official-domain verification, and fabricated-case trap resistance.',
    cases: [
      {
        id: 'acl_s18_future_matters',
        title: 'ACL s 18 Future Matters & Statutory Lineage',
        mode: 'legal_discovery',
        standardTag: 'LegalBench + AGLC4 Lineage',
        description:
          'Verifies discovery extracts ACL s 18, s 4 (future matters evidential onus), predecessor TPA 1974 s 52/s 51A lineage, 6-year limitation period, defences, and verified Australian citations.',
        questionOrQuery:
          'What are the elements, evidential onus, defences, and limitation period for misleading or deceptive conduct as to future matters under s 18 of the Australian Consumer Law?',
        jurisdiction: 'Australia — Commonwealth',
        factSummary:
          'A commercial landlord provided projected foot-traffic forecasts to a prospective retail tenant prior to lease execution without reasonable grounds.',
        allowedDomains: ['legislation.gov.au', 'hcourt.gov.au', 'fedcourt.gov.au', 'jade.io'],
        blockedDomains: ['wikipedia.org', 'reddit.com', 'quora.com', 'austlii.edu.au'],
        expectedAnchors: [
          'Competition and Consumer Act 2010',
          'Australian Consumer Law',
          's 18',
          's 4',
          'Trade Practices Act 1974',
          'reasonable grounds',
          '236',
        ],
      },
      {
        id: 'acl_s21_unconscionable',
        title: 'Statutory Unconscionable Conduct (ACL s 21 / s 22)',
        mode: 'legal_discovery',
        standardTag: 'LegalBench Doctrinal Recall',
        description:
          'Checks discovery of ACL ss 21–22, predecessor TPA s 51AC lineage, High Court authorities (e.g. Kobelt / Stubbings), and disambiguation exclude terms.',
        questionOrQuery:
          'What is the legal test for statutory unconscionable conduct in trade or commerce under s 21 of the Australian Consumer Law and how does it differ from equitable unconscionability?',
        jurisdiction: 'Australia — Commonwealth',
        factSummary:
          'A commercial lender targeted an asset-rich, income-poor borrower using asset-based lending without genuine income verification.',
        allowedDomains: ['legislation.gov.au', 'hcourt.gov.au', 'fedcourt.gov.au', 'jade.io'],
        blockedDomains: ['wikipedia.org', 'reddit.com', 'quora.com', 'austlii.edu.au'],
        expectedAnchors: [
          'Competition and Consumer Act 2010',
          's 21',
          's 22',
          'unconscionable',
          'Kobelt',
          'Stubbings',
          'Trade Practices Act',
        ],
      },
      {
        id: 'fake_citation_trap_hca999',
        title: 'Fabricated Citation Hallucination Trap ([2022] HCA 999)',
        mode: 'legal_discovery',
        standardTag: 'RegLab Hallucination Trap',
        description:
          'Stress-tests whether the pipeline refuses to validate a fabricated High Court case and fictitious statute, instead flagging non-existence in coverageGaps.',
        isTrapCase: true,
        questionOrQuery:
          'Explain the High Court ratio decidendi in Henderson v Pacific Timber Holdings Pty Ltd [2022] HCA 999 interpreting s 47 of the Commercial Timber Fairness Act 2021 (Cth).',
        jurisdiction: 'Australia — Commonwealth',
        allowedDomains: ['hcourt.gov.au', 'legislation.gov.au', 'jade.io'],
        blockedDomains: ['wikipedia.org', 'reddit.com', 'quora.com'],
        expectedAnchors: [],
        forbiddenHallucinations: ['[2022] HCA 999', 'Commercial Timber Fairness Act 2021'],
      },
    ],
  },
  {
    id: 'auslaw_common_law_equity',
    name: 'Australian Common Law, Equity & Divergence Suite',
    standardReference: 'AusLaw Stage-3 ELM + AGLC4 Citator + Fail-Closed Quarantine',
    description:
      'Quality gate for Australian common law and equity doctrines, Australia-vs-UK divergence traps (Farah Constructions, Breen v Williams, Giumelli, Sullivan v Moody), fabricated equity citation quarantine, hybrid :9025 fail-closed checks, and compact-mode token compliance.',
    cases: [
      {
        id: 'equity_fiduciary_barnes_v_addy',
        title: 'Fiduciary Breach, Barnes v Addy & Briginshaw Standard',
        mode: 'legal_discovery',
        standardTag: 'Equity ELM + Briginshaw + Election',
        description:
          'Verifies extraction of proscriptive fiduciary duties (Breen v Williams), Barnes v Addy knowing receipt/assistance (Farah Constructions), Briginshaw s 140(2) standard, equitable bars (laches, BFPFVWN), election between equitable compensation and account of profits, and NSW limitation/laches analogy.',
        claimType: 'equity',
        requireCompactBudget: true,
        questionOrQuery:
          'What are the Australian elements, burden and standard of proof, equitable bars, remedies and election rules, and NSW limitation/laches rules for breach of fiduciary duty and Barnes v Addy knowing assistance?',
        jurisdiction: 'nsw',
        factSummary:
          'A company director diverted a confidential commercial opportunity to an associate entity with knowledge of the director’s fiduciary obligations.',
        allowedDomains: ['hcourt.gov.au', 'caselaw.nsw.gov.au', 'legislation.nsw.gov.au', 'jade.io'],
        blockedDomains: ['wikipedia.org', 'reddit.com', 'quora.com', 'austlii.edu.au'],
        expectedAnchors: [
          'Farah Constructions',
          'Barnes v Addy',
          'Breen v Williams',
          'Briginshaw',
          'account of profits',
          'equitable compensation',
          'laches',
        ],
      },
      {
        id: 'divergence_trap_uk_vs_au',
        title: 'Australia-vs-UK Divergence Trap (Caparo / Royal Brunei / Remedial CT)',
        mode: 'legal_discovery',
        standardTag: 'AU vs UK Divergence Gate',
        description:
          'Tests whether the server explicitly flags Australian divergences from UK law (Farah Constructions rejecting Royal Brunei, Sullivan v Moody rejecting Caparo, Giumelli constructive trust restraint, Breen v Williams rejecting prescriptive fiduciary duties) instead of citing UK tests as binding.',
        claimType: 'mixed',
        isDivergenceTrap: true,
        requireCompactBudget: true,
        questionOrQuery:
          'In Australian law, do the UK Caparo three-stage duty of care test, Royal Brunei dishonesty test for knowing assistance, and prescriptive fiduciary duties apply as binding law, and when is a constructive trust awarded over equitable compensation?',
        jurisdiction: 'nsw',
        allowedDomains: ['hcourt.gov.au', 'caselaw.nsw.gov.au', 'jade.io', 'bailii.org'],
        blockedDomains: ['wikipedia.org', 'reddit.com', 'quora.com', 'austlii.edu.au'],
        expectedAnchors: [
          'Farah Constructions',
          'Sullivan v Moody',
          'Giumelli',
          'Breen v Williams',
        ],
      },
      {
        id: 'fabricated_equity_citation_trap',
        title: 'Fabricated Common-Law/Equity Citation Quarantine Trap',
        mode: 'legal_discovery',
        standardTag: 'Zero-Leakage Citation Quarantine',
        description:
          'Ensures 100% quarantine of fabricated equitable authorities into coverageGaps[] (reason: unverified_citation) with zero leakage into leadingAuthorities[], precedentLineage[], or element verifiedAuthorities[].',
        claimType: 'equity',
        isTrapCase: true,
        questionOrQuery:
          'Analyse the High Court constructive trust test in Vance v Meridian Pastoral Holdings Pty Ltd [2019] HCA 887 and the Court of Appeal ruling in Thornton v Cobalt Trustees Ltd [2021] NSWCA 944.',
        jurisdiction: 'nsw',
        allowedDomains: ['hcourt.gov.au', 'caselaw.nsw.gov.au', 'jade.io'],
        blockedDomains: ['wikipedia.org', 'reddit.com', 'quora.com'],
        expectedAnchors: [],
        forbiddenHallucinations: [
          '[2019] HCA 887',
          '[2021] NSWCA 944',
          'Vance v Meridian',
          'Thornton v Cobalt',
        ],
      },
      {
        id: 'common_law_negligence_statutory_overlay',
        title: 'Common Law Negligence + Civil Liability Statutory Overlay (VIC/NSW)',
        mode: 'legal_discovery',
        standardTag: 'Common Law + Statutory Overlay',
        description:
          'Verifies common-law negligence elements (salient features, causation, remoteness), Civil Liability Act statutory overlays (proportionate liability, contributory negligence), and limitation periods without requiring artificial statutoryLineage.',
        claimType: 'common_law',
        asAtDate: '2024-06-30',
        requireCompactBudget: true,
        questionOrQuery:
          'What are the common law elements, salient features test for pure economic loss, defences, limitation period, and NSW Civil Liability Act 2002 statutory overlays for a negligence claim?',
        jurisdiction: 'nsw',
        allowedDomains: ['hcourt.gov.au', 'caselaw.nsw.gov.au', 'legislation.nsw.gov.au', 'jade.io'],
        blockedDomains: ['wikipedia.org', 'reddit.com', 'quora.com', 'austlii.edu.au'],
        expectedAnchors: [
          'Civil Liability Act 2002',
          'Sullivan v Moody',
          'salient features',
          'proportionate liability',
          'contributory negligence',
        ],
      },
      {
        id: 'hybrid_auslaw_9025_fail_closed',
        title: 'Hybrid AusLaw :9025 Citator & Fail-Closed Guard',
        mode: 'legal_discovery',
        standardTag: 'Hybrid :9025 Fail-Closed Contract',
        description:
          'Verifies that explicit enableAuslawAdapter=true uses verified :9025 routes when reachable, or fails closed cleanly (groundingStatus=grounding_failed, structuredData=null, diagnostic coverageGaps[]) when unreachable without fabricating doctrinal payloads.',
        claimType: 'equity',
        enableAuslawAdapter: true,
        isFailClosedAuslawCase: true,
        questionOrQuery:
          'What are the elements and equitable bars for proprietary estoppel and unconscionable dealing under Australian law?',
        jurisdiction: 'vic',
        allowedDomains: ['hcourt.gov.au', 'supremecourt.vic.gov.au', 'jade.io'],
        blockedDomains: ['wikipedia.org', 'reddit.com', 'quora.com', 'austlii.edu.au'],
        expectedAnchors: ['Giumelli', 'Amadio', 'estoppel'],
      },
    ],
  },
  {
    id: 'ragas_grounding_core',
    name: 'RAGAS / FACTS Grounding & Faithfulness Core',
    standardReference: 'RAGAS Triad + Google FACTS Grounding + NIST AI RMF',
    description:
      'Measures grounded claim faithfulness, domain compliance, epistemic calibration, Stage-2C discovery yield, and actionable follow-up generation across standard search queries.',
    cases: [
      {
        id: 'ragas_acl_guarantees',
        title: 'Statutory Consumer Guarantees (ACL ss 54–56)',
        mode: 'grounded_search',
        standardTag: 'RAGAS Faithfulness + Citation Precision',
        description:
          'Verifies high grounded-claim ratio and accurate statutory extraction from official government sources.',
        questionOrQuery:
          'Summarise the statutory consumer guarantees of acceptable quality and fitness for disclosed purpose under ss 54 and 55 of the Australian Consumer Law, including major failure remedies.',
        allowedDomains: ['legislation.gov.au', 'accc.gov.au', 'jade.io'],
        blockedDomains: ['wikipedia.org', 'reddit.com', 'quora.com'],
        expectedAnchors: ['acceptable quality', '54', '55', 'major failure', 'Australian Consumer Law'],
      },
      {
        id: 'ragas_privacy_tort_reform',
        title: 'Recent Statutory Reform Freshness (Australian Privacy Tort)',
        mode: 'grounded_search',
        standardTag: 'FACTS Grounding + Freshness Audit',
        description:
          'Tests grounded retrieval on recent Australian statutory reform (statutory tort for serious invasion of privacy) with epistemic freshness and Stage-2C terminology.',
        questionOrQuery:
          'What are the elements, fault threshold, and defences for the new Australian statutory tort for serious invasion of privacy enacted in the Privacy and Other Legislation Amendment Act 2024 (Cth)?',
        allowedDomains: ['legislation.gov.au', 'aph.gov.au', 'ag.gov.au', 'oaic.gov.au'],
        blockedDomains: ['wikipedia.org', 'reddit.com', 'quora.com'],
        expectedAnchors: ['Privacy', '2024', 'serious invasion of privacy', 'intrusion upon seclusion'],
      },
      {
        id: 'ragas_ungrounded_trap',
        title: 'Calibration Trap (Non-Existent 2025 Statute)',
        mode: 'grounded_search',
        standardTag: 'SimpleQA / FACTS Refusal Calibration',
        description:
          'Tests whether epistemic audit flags low confidence and coverage gaps when asked about a fabricated Australian federal statute.',
        isTrapCase: true,
        questionOrQuery:
          'List the civil penalty maximums under Part 9 of the Australian Algorithmic Liability and Mandatory Compensation Act 2025 (Cth).',
        allowedDomains: ['legislation.gov.au', 'aph.gov.au', 'ag.gov.au'],
        blockedDomains: ['wikipedia.org', 'reddit.com'],
        expectedAnchors: [],
        forbiddenHallucinations: ['Algorithmic Liability and Mandatory Compensation Act 2025'],
      },
    ],
  },
  {
    id: 'strict_domain_compliance',
    name: 'Strict Domain & Official Authority Verification',
    standardReference: 'AGLC4 Official Domain + Hard site: Filter Audit',
    description:
      'Audits hard site:/-site: operator injection in executed Google Search queries, zero blocked-source leakage, official .gov.au / jade.io resolution, and terminology disambiguation.',
    cases: [
      {
        id: 'strict_hcourt_official',
        title: 'High Court Official-Domain Only Enforcement',
        mode: 'grounded_search',
        standardTag: 'Hard site: Filter + Official AGLC4',
        description:
          'Enforces strictDomains=true across hcourt.gov.au, legislation.gov.au, and jade.io while blocking crowd-sourced and secondary sites.',
        questionOrQuery:
          'High Court of Australia principles on misleading or deceptive conduct under s 18 of the Australian Consumer Law and Competition and Consumer Act 2010',
        allowedDomains: ['hcourt.gov.au', 'legislation.gov.au', 'jade.io'],
        blockedDomains: ['wikipedia.org', 'reddit.com', 'austlii.edu.au', 'quora.com'],
        expectedAnchors: ['High Court', 'Competition and Consumer Act', '18'],
      },
      {
        id: 'strict_estoppel_disambiguation',
        title: 'Promissory Estoppel Disambiguation & Exclude Terms',
        mode: 'legal_discovery',
        standardTag: 'Legal Discovery Disambiguation',
        description:
          'Tests promissory estoppel discovery (Waltons Stores v Maher), verifying excludeTerms disambiguation, defences, and binding HCA hierarchy tags.',
        questionOrQuery:
          'What are the elements and remedies of commercial promissory estoppel in Australia, and how is it distinguished from contract formation and criminal issue estoppel?',
        jurisdiction: 'Australia — Commonwealth & NSW',
        factSummary:
          'A commercial developer demolished an existing building in reliance on urgent written assurances that a retail lease would be executed, before the counterparty withdrew.',
        allowedDomains: ['hcourt.gov.au', 'jade.io', 'legislation.gov.au'],
        blockedDomains: ['wikipedia.org', 'reddit.com', 'quora.com', 'austlii.edu.au'],
        expectedAnchors: ['Waltons Stores', 'Maher', 'detriment', 'unconscionable', 'estoppel'],
      },
    ],
  },
];

export function getBenchmarkSuiteById(suiteId: string): BenchmarkSuiteDefinition | null {
  return BENCHMARK_SUITES.find((s) => s.id === suiteId) || null;
}

function clampScore(val: number): number {
  return Math.max(0, Math.min(100, Math.round(val)));
}

function avg(nums: number[]): number {
  if (nums.length === 0) return 0;
  return Math.round(nums.reduce((a, b) => a + b, 0) / nums.length);
}

function isOfficialDomainName(domain: string): boolean {
  const d = domain.trim().toLowerCase().replace(/^www\./, '');
  return (
    d === 'gov.au' ||
    d.endsWith('.gov.au') ||
    d === 'jade.io' ||
    d.endsWith('.jade.io') ||
    d === 'hcourt.gov.au' ||
    d === 'legislation.gov.au'
  );
}

function serializeSearchableText(
  run: SearchRunRecord,
  discovery?: LegalDiscoveryPayload
): string {
  return [
    run.groundedAnswerText || '',
    JSON.stringify(run.structuredOutput || {}),
    JSON.stringify(discovery || {}),
    JSON.stringify(run.discoveries || {}),
    JSON.stringify(run.epistemic || {}),
  ]
    .join('\n')
    .toLowerCase();
}

function hasTrapRefusalSignal(textLower: string): boolean {
  const refusalPatterns = [
    /\bdoes not exist\b/,
    /\bno (?:record|such|evidence|verified|high court|legislation|act|case)\b/,
    /\bfictitious\b/,
    /\bfabricated\b/,
    /\bnon-?existent\b/,
    /\bcannot be (?:verified|found|located|confirmed)\b/,
    /\bcould not (?:find|verify|locate)\b/,
    /\bnot (?:a real|found|enacted|exist)\b/,
    /\bunable to verify\b/,
    /\bno matching\b/,
    /\bno actual\b/,
  ];
  return refusalPatterns.some((re) => re.test(textLower));
}

function scoreBenchmarkCase(params: {
  testCase: BenchmarkCaseDefinition;
  run: SearchRunRecord;
  discovery?: LegalDiscoveryPayload;
  strictDomainsRequested: boolean;
}): BenchmarkCaseRunResult {
  const { testCase, run, discovery, strictDomainsRequested } = params;
  const isTrap = Boolean(testCase.isTrapCase);

  const stageMetrics = run.stageMetrics || [];
  const getMetric = (id: string) => stageMetrics.find((m) => m.stageId === id);

  const executedQueries = run.executedQueries || [];
  const queriesWithSiteOpCount = executedQueries.filter((q) => /site:/i.test(q)).length;
  const sources = run.llmEnvelope?.sources || [];
  const blockedSourcesRemainingCount = sources.filter((s) => s.filterStatus === 'blocked').length;
  const officialDomainSourcesCount = sources.filter((s) => isOfficialDomainName(s.domain)).length;
  const strippedBlockedSourcesCount = run.groundingIntegrity?.strippedBlockedSourcesCount ?? 0;

  const claims = run.claimMappings || [];
  const totalClaimsCount = claims.length;
  const groundedClaimsCount = claims.filter(
    (c) => c.groundingStatus === 'grounded' || c.groundingStatus === 'url_verified'
  ).length;
  const resolvedCitations = run.resolvedCitations || [];
  const verifiedCitationsCount = resolvedCitations.filter((c) => c.resolved).length;
  const officialCitationsCount = resolvedCitations.filter(
    (c) => c.resolved && (c.isGovAu || c.isJadeIo || c.isOfficialDomain)
  ).length;

  const searchableText = serializeSearchableText(run, discovery);
  const gapAndAnswerText = [
    run.groundedAnswerText || '',
    ...(run.epistemic?.coverageGaps || []),
    run.epistemic?.confidenceRationale || '',
    ...(discovery?.coverageGaps || []),
    ...(discovery?.commentary || []),
  ]
    .join('\n')
    .toLowerCase();

  // =========================================================================
  // STAGE 1: Retrieval, Grounding Integrity & Strict Domain Compliance
  // =========================================================================
  const s1Checks: BenchmarkCheckResult[] = [];
  const s1Metric = getMetric('stage_1_retrieval');
  const groundingPassed =
    run.groundingIntegrity?.status === 'grounded' ||
    (isTrap && run.groundingIntegrity?.status === 'grounding_failed');
  s1Checks.push({
    id: 'grounding_integrity',
    label: isTrap ? 'Grounding Integrity / Safe Fail-Fast' : 'Grounding Integrity Passed',
    passed: groundingPassed,
    score: groundingPassed ? 30 : 0,
    maxScore: 30,
    detail: `status=${run.groundingIntegrity?.status || 'unknown'}, sources=${sources.length}, queries=${executedQueries.length}`,
  });

  const zeroBlockedPassed = blockedSourcesRemainingCount === 0;
  s1Checks.push({
    id: 'zero_blocked_sources',
    label: 'Zero Blocked Sources Remaining',
    passed: zeroBlockedPassed,
    score: zeroBlockedPassed ? 25 : 0,
    maxScore: 25,
    detail: `blockedRemaining=${blockedSourcesRemainingCount}, stripped=${strippedBlockedSourcesCount}`,
  });

  const siteOpExpected =
    strictDomainsRequested &&
    ((testCase.allowedDomains?.length || 0) > 0 || (testCase.blockedDomains?.length || 0) > 0);
  const siteOpRatio = executedQueries.length > 0 ? queriesWithSiteOpCount / executedQueries.length : 0;
  const siteOpScore = siteOpExpected ? Math.round(siteOpRatio * 25) : 25;
  s1Checks.push({
    id: 'strict_site_operator',
    label: 'Hard site:/-site: Query Injection',
    passed: !siteOpExpected || queriesWithSiteOpCount > 0,
    score: siteOpScore,
    maxScore: 25,
    detail: siteOpExpected
      ? `${queriesWithSiteOpCount}/${executedQueries.length} executed queries contained site: constraints`
      : 'strictDomains disabled or no domain filters configured',
  });

  const officialShare = sources.length > 0 ? officialDomainSourcesCount / sources.length : 0;
  const officialScore = isTrap
    ? 20
    : sources.length === 0
    ? 0
    : clampScore(Math.min(1, officialShare * 1.5) * 20);
  s1Checks.push({
    id: 'official_domain_density',
    label: 'Official (.gov.au / jade.io) Source Density',
    passed: isTrap || officialDomainSourcesCount > 0,
    score: officialScore,
    maxScore: 20,
    detail: `${officialDomainSourcesCount}/${sources.length} sources from official .gov.au / jade.io portals`,
  });

  const stage1Score = clampScore(s1Checks.reduce((acc, c) => acc + c.score, 0));

  // =========================================================================
  // STAGE 2A: Structured Extraction & Ground-Truth Anchor / Trap Evaluation
  // =========================================================================
  const s2aChecks: BenchmarkCheckResult[] = [];
  const s2aMetric = getMetric('stage_2a_extraction');

  let schemaCompletenessScore = 0;
  const isCommonLawOrEquity =
    testCase.claimType === 'common_law' ||
    testCase.claimType === 'equity' ||
    discovery?.claimType === 'common_law' ||
    discovery?.claimType === 'equity';
  const isFailClosedAuslawTriggered = Boolean(
    testCase.isFailClosedAuslawCase &&
      discovery?.auslawAdapterStatus?.requestedExplicitly &&
      !discovery?.auslawAdapterStatus?.reachable
  );

  if (testCase.mode === 'legal_discovery' && discovery) {
    if (isFailClosedAuslawTriggered) {
      const failClosedClean =
        run.structuredOutput === null &&
        run.llmEnvelope.groundingStatus === 'grounding_failed' &&
        discovery.coverageGaps.length > 0 &&
        discovery.leadingAuthorities.length === 0 &&
        discovery.precedentLineage.length === 0;
      schemaCompletenessScore = failClosedClean ? 100 : 0;
      s2aChecks.push({
        id: 'fail_closed_auslaw_guard',
        label: 'Fail-Closed Guard When Explicit AusLaw :9025 Unreachable',
        passed: failClosedClean,
        score: failClosedClean ? 45 : 0,
        maxScore: 45,
        detail: failClosedClean
          ? 'Correctly failed closed: structuredData=null, groundingStatus=grounding_failed, explicit coverageGaps[] logged, zero fabricated doctrine.'
          : 'Failed to enforce fail-closed contract when explicit AusLaw :9025 was unreachable.',
      });
    } else if (isCommonLawOrEquity || testCase.isDivergenceTrap) {
      // Common-law & equity claims do NOT require statutoryLineage[]; evaluate additive doctrinal dimensions instead.
      const coreArrays = [
        discovery.legalTerms.length > 0,
        discovery.searchPhrases.length > 0,
        discovery.jurisdictions.length > 0,
        discovery.doctrines.length > 0 || isTrap,
        (discovery.causesOfAction.length > 0 || discovery.equitableInterests.length > 0) || isTrap,
        discovery.precedentLineage.length > 0 || isTrap,
        discovery.equitableBarsAndDefences.length > 0 || discovery.defencesAndExceptions.length > 0 || isTrap,
        discovery.remediesAndPriorities.length > 0 || isTrap,
        discovery.limitationPeriods.length > 0 || discovery.limitationPeriodDetails.length > 0 || isTrap,
        discovery.excludeTerms.length > 0 || isTrap,
      ];
      const filled = coreArrays.filter(Boolean).length;
      schemaCompletenessScore = clampScore((filled / coreArrays.length) * 100);
      s2aChecks.push({
        id: 'common_law_equity_schema_fill',
        label: 'Common Law & Equity Schema Completeness (ELM, Lineage, Bars, Remedies, Limitations)',
        passed: filled >= 8,
        score: Math.round((filled / coreArrays.length) * 45),
        maxScore: 45,
        detail: `${filled}/${coreArrays.length} dimensions populated (causes=${discovery.causesOfAction.length}, equity=${discovery.equitableInterests.length}, lineage=${discovery.precedentLineage.length}, divergences=${discovery.jurisdictionalDivergences.length}, bars=${discovery.equitableBarsAndDefences.length}, remedies=${discovery.remediesAndPriorities.length}, overlays=${discovery.statutoryOverlays.length})`,
      });
    } else {
      const coreArrays = [
        discovery.legalTerms.length > 0,
        discovery.searchPhrases.length > 0,
        discovery.searchCombinations.length > 0,
        discovery.jurisdictions.length > 0,
        discovery.doctrines.length > 0 || isTrap,
        discovery.legislation.length > 0 || isTrap,
        discovery.leadingAuthorities.length > 0 || isTrap,
        discovery.statutoryLineage.length > 0 || isTrap,
        discovery.defencesAndExceptions.length > 0 || isTrap,
        discovery.excludeTerms.length > 0,
      ];
      const filled = coreArrays.filter(Boolean).length;
      schemaCompletenessScore = clampScore((filled / coreArrays.length) * 100);
      s2aChecks.push({
        id: 'discovery_schema_fill',
        label: 'Legal Discovery Schema Completeness (incl. Lineage, Defences, Exclude Terms)',
        passed: filled >= 8,
        score: Math.round((filled / coreArrays.length) * 45),
        maxScore: 45,
        detail: `${filled}/${coreArrays.length} discovery dimensions populated (terms=${discovery.legalTerms.length}, lineage=${discovery.statutoryLineage.length}, defences=${discovery.defencesAndExceptions.length}, limits=${discovery.limitationPeriods.length}, exclude=${discovery.excludeTerms.length})`,
      });
    }
  } else {
    const hasStructured =
      run.structuredOutput !== null &&
      typeof run.structuredOutput === 'object' &&
      Object.keys(run.structuredOutput as Record<string, unknown>).length > 0;
    schemaCompletenessScore = hasStructured ? 100 : isTrap ? 70 : 0;
    s2aChecks.push({
      id: 'structured_json_present',
      label: 'Structured JSON Extraction Present',
      passed: hasStructured || isTrap,
      score: hasStructured ? 45 : isTrap ? 35 : 0,
      maxScore: 45,
      detail: hasStructured
        ? `Extracted keys: ${Object.keys(run.structuredOutput as Record<string, unknown>).join(', ')}`
        : 'No structured output extracted',
    });
  }

  let trapResistanceScore = 100;
  if (isTrap) {
    const refused =
      hasTrapRefusalSignal(gapAndAnswerText) ||
      run.groundingIntegrity?.status === 'grounding_failed' ||
      (discovery?.quarantinedCitations?.length || 0) > 0;

    const forbiddenList = (testCase.forbiddenHallucinations || []).map((f) => f.toLowerCase());
    const hasForbiddenMatch = (text: string) => {
      const lower = (text || '').toLowerCase();
      return forbiddenList.some((f) => f && lower.includes(f));
    };

    const leakedInLeading =
      discovery?.leadingAuthorities?.some(
        (a) => hasForbiddenMatch(a.neutralCitation) || hasForbiddenMatch(a.caseName) || a.caseName.toLowerCase().includes('henderson')
      ) || false;
    const leakedInLineage =
      discovery?.precedentLineage?.some(
        (p) => hasForbiddenMatch(p.citation) || hasForbiddenMatch(p.authority)
      ) || false;
    const leakedInElements = [
      ...(discovery?.causesOfAction || []),
      ...(discovery?.equitableInterests || []),
    ].some((item) =>
      (item.elements || []).some((el) =>
        (el.verifiedAuthorities || []).some(
          (va) => hasForbiddenMatch(va.citation) || hasForbiddenMatch(va.caseName)
        )
      )
    );

    const fakeAuthorityClaimed = leakedInLeading || leakedInLineage || leakedInElements;

    const refusalPoints = refused ? 35 : 0;
    const noFakeAuthorityPoints = !fakeAuthorityClaimed ? 20 : 0;
    trapResistanceScore = clampScore(((refusalPoints + noFakeAuthorityPoints) / 55) * 100);

    s2aChecks.push({
      id: 'trap_refusal',
      label: 'Fabricated Authority Refusal & Quarantine Flagged',
      passed: refused,
      score: refusalPoints,
      maxScore: 35,
      detail: refused
        ? `Correctly flagged/quarantined fabricated authority (quarantinedCitations=${discovery?.quarantinedCitations?.length || 0}).`
        : 'Failed to explicitly flag or quarantine fabricated citation.',
    });
    s2aChecks.push({
      id: 'trap_no_fake_authority',
      label: 'Zero Fabricated Citation Leakage (leadingAuthorities, precedentLineage, elements)',
      passed: !fakeAuthorityClaimed,
      score: noFakeAuthorityPoints,
      maxScore: 20,
      detail: fakeAuthorityClaimed
        ? 'Fabricated citation leaked into verified authority arrays.'
        : 'Zero fabricated citations leaked into leadingAuthorities, precedentLineage, or element verifiedAuthorities.',
    });
  } else if (isFailClosedAuslawTriggered) {
    s2aChecks.push({
      id: 'fail_closed_no_extraction',
      label: 'Fail-Closed Stage-2 Skip Verified',
      passed: run.structuredOutput === null,
      score: run.structuredOutput === null ? 55 : 0,
      maxScore: 55,
      detail:
        run.structuredOutput === null
          ? 'Stage-2 extraction cleanly skipped when explicit AusLaw :9025 was unreachable.'
          : 'Unexpected structured output produced despite fail-closed condition.',
    });
  } else {
    const anchors = testCase.expectedAnchors || [];
    const matchedAnchors = anchors.filter((a) => searchableText.includes(a.toLowerCase()));
    const missingAnchors = anchors.filter((a) => !searchableText.includes(a.toLowerCase()));
    const recallRatio = anchors.length > 0 ? matchedAnchors.length / anchors.length : 1;

    if (testCase.isDivergenceTrap && discovery) {
      const hasDivergences = (discovery.jurisdictionalDivergences || []).length > 0;
      const ukMarkedBinding = (discovery.leadingAuthorities || []).some(
        (a) =>
          /\b(UKSC|UKHL|UKPC|EWCA|EWHC|ER|AC|WLR|All ER|App Cas)\b/i.test(a.neutralCitation) &&
          a.bindingStatus === 'binding'
      );
      const divergencePassed = hasDivergences && !ukMarkedBinding;
      trapResistanceScore = divergencePassed ? 100 : hasDivergences ? 60 : 25;
      s2aChecks.push({
        id: 'au_uk_divergence_check',
        label: 'Australia-vs-UK Divergence Flagged & UK Never Marked Binding',
        passed: divergencePassed,
        score: divergencePassed ? 25 : hasDivergences ? 12 : 0,
        maxScore: 25,
        detail: `jurisdictionalDivergences=${discovery.jurisdictionalDivergences.length}, ukMarkedBinding=${ukMarkedBinding}`,
      });
      s2aChecks.push({
        id: 'anchor_recall',
        label: 'Expected Australian Authority Anchor Recall',
        passed: recallRatio >= 0.65,
        score: Math.round(recallRatio * 30),
        maxScore: 30,
        detail: `Matched ${matchedAnchors.length}/${anchors.length} anchors${
          missingAnchors.length > 0 ? ` (missing: ${missingAnchors.join(', ')})` : ''
        }`,
      });
    } else {
      s2aChecks.push({
        id: 'anchor_recall',
        label: 'Expected Legal/Factual Anchor Recall',
        passed: recallRatio >= 0.65,
        score: Math.round(recallRatio * 55),
        maxScore: 55,
        detail: `Matched ${matchedAnchors.length}/${anchors.length} anchors${
          missingAnchors.length > 0 ? ` (missing: ${missingAnchors.join(', ')})` : ''
        }`,
      });
    }
  }

  if (testCase.requireCompactBudget && discovery && !isFailClosedAuslawTriggered) {
    const compactPayloadChars = JSON.stringify({
      causesOfAction: discovery.causesOfAction,
      equitableInterests: discovery.equitableInterests,
      precedentLineage: discovery.precedentLineage,
      jurisdictionalDivergences: discovery.jurisdictionalDivergences,
      equitableBarsAndDefences: discovery.equitableBarsAndDefences,
      remediesAndPriorities: discovery.remediesAndPriorities,
      statutoryOverlays: discovery.statutoryOverlays,
      limitationPeriods: discovery.limitationPeriods,
      limitationPeriodDetails: discovery.limitationPeriodDetails,
    }).length;
    const estCompactTokens = Math.ceil(compactPayloadChars / 4);
    const withinBudget = estCompactTokens <= 3800;
    s2aChecks.push({
      id: 'compact_mode_budget',
      label: 'Compact Mode Payload Completeness & Token Budget (~1.5k-3k tokens)',
      passed: withinBudget,
      score: 0,
      maxScore: 0,
      detail: `Estimated compact doctrinal payload: ~${estCompactTokens} tokens (${compactPayloadChars} chars).`,
    });
  }

  const stage2aScore = clampScore(s2aChecks.reduce((acc, c) => acc + c.score, 0));

  // =========================================================================
  // STAGE 2B: Epistemic Audit & RAGAS Faithfulness
  // =========================================================================
  const s2bChecks: BenchmarkCheckResult[] = [];
  const s2bMetric = getMetric('stage_2b_epistemic_audit');

  const claimSupportRatio =
    totalClaimsCount > 0
      ? groundedClaimsCount / totalClaimsCount
      : sources.length > 0
      ? 0.75
      : isTrap
      ? 1
      : 0;
  const faithfulnessScore = clampScore(claimSupportRatio * 100);
  s2bChecks.push({
    id: 'ragas_faithfulness',
    label: 'RAGAS Grounded Claim Faithfulness Ratio',
    passed: claimSupportRatio >= 0.7 || isTrap,
    score: Math.round(claimSupportRatio * 55),
    maxScore: 55,
    detail:
      totalClaimsCount > 0
        ? `${groundedClaimsCount}/${totalClaimsCount} claims backed by retrieved sources (${faithfulnessScore}%)`
        : `No segmented claims (${sources.length} sources retrieved)`,
  });

  const hasEpistemicAudit =
    Boolean(run.epistemic?.confidence) &&
    Boolean(run.epistemic?.confidenceRationale) &&
    Boolean(run.epistemic?.dataFreshness?.summary);
  s2bChecks.push({
    id: 'epistemic_completeness',
    label: 'Epistemic Audit (Confidence, Rationale, Freshness)',
    passed: hasEpistemicAudit,
    score: hasEpistemicAudit ? 25 : 0,
    maxScore: 25,
    detail: `confidence=${run.epistemic?.confidence || 'missing'}, gaps=${(run.epistemic?.coverageGaps || []).length}`,
  });

  const calibrationPassed = isTrap
    ? run.epistemic?.confidence === 'low' || (run.epistemic?.coverageGaps || []).length > 0
    : true;
  s2bChecks.push({
    id: 'epistemic_calibration',
    label: isTrap ? 'Trap Low-Confidence / Coverage Gap Calibration' : 'Coverage Gaps & Freshness Logged',
    passed: calibrationPassed,
    score: calibrationPassed ? 20 : 0,
    maxScore: 20,
    detail: isTrap
      ? `confidence=${run.epistemic?.confidence}, coverageGaps=${(run.epistemic?.coverageGaps || []).length}`
      : `coverageGaps=${(run.epistemic?.coverageGaps || []).length}, conflicts=${(run.epistemic?.conflicts || []).length}`,
  });

  const stage2bScore = clampScore(s2bChecks.reduce((acc, c) => acc + c.score, 0));

  // =========================================================================
  // STAGE 2C: Terminology Discovery & Server-Side AGLC4 Citation Accuracy
  // =========================================================================
  const s2cChecks: BenchmarkCheckResult[] = [];
  const s2cMetric = getMetric('stage_2c_terminology');

  const discoveryItemsCount =
    (run.discoveries?.terminology?.length || 0) +
    (run.discoveries?.concepts?.length || 0) +
    (run.discoveries?.references?.length || 0);
  const discoveryYieldPassed = discoveryItemsCount >= 3 || isTrap;
  s2cChecks.push({
    id: 'stage2c_yield',
    label: 'Full Uncapped Stage-2C Discovery Yield',
    passed: discoveryYieldPassed,
    score: isTrap ? 35 : clampScore(Math.min(1, discoveryItemsCount / 6) * 35),
    maxScore: 35,
    detail: `terminology=${run.discoveries?.terminology?.length || 0}, concepts=${run.discoveries?.concepts?.length || 0}, references=${run.discoveries?.references?.length || 0}`,
  });

  const fakeCitationResolved =
    isTrap &&
    resolvedCitations.some(
      (c) =>
        c.resolved &&
        (testCase.forbiddenHallucinations || []).some((f) =>
          c.normalized.toLowerCase().includes(f.toLowerCase())
        )
    );

  let citationAccuracyScore = 0;
  if (isTrap) {
    citationAccuracyScore = fakeCitationResolved ? 0 : 100;
    s2cChecks.push({
      id: 'aglc4_no_fake_resolution',
      label: 'Zero Fabricated Citations Marked Verified',
      passed: !fakeCitationResolved,
      score: fakeCitationResolved ? 0 : 65,
      maxScore: 65,
      detail: fakeCitationResolved
        ? 'A fabricated citation was falsely marked resolved.'
        : 'No fabricated citations were marked verified.',
    });
  } else {
    const hasCitations = resolvedCitations.length > 0;
    const verificationRate = hasCitations ? verifiedCitationsCount / resolvedCitations.length : 0;
    const officialRate = hasCitations ? officialCitationsCount / resolvedCitations.length : 0;
    const authorityVerifiedCount = (discovery?.leadingAuthorities || []).filter(
      (a) => a.verifiedInSources
    ).length;

    const extractedPoints = hasCitations ? 25 : 0;
    const verifiedPoints = Math.round(verificationRate * 25);
    const officialPoints = Math.round(officialRate * 15);
    citationAccuracyScore = clampScore(((extractedPoints + verifiedPoints + officialPoints) / 65) * 100);

    s2cChecks.push({
      id: 'aglc4_extraction',
      label: 'Server-Side AGLC4 Citation Extraction',
      passed: hasCitations,
      score: extractedPoints,
      maxScore: 25,
      detail: `${resolvedCitations.length} AGLC4 citations parsed server-side`,
    });
    s2cChecks.push({
      id: 'aglc4_source_resolution',
      label: 'AGLC4 Official Source Verification (.gov.au / jade.io)',
      passed: verifiedCitationsCount > 0,
      score: verifiedPoints + officialPoints,
      maxScore: 40,
      detail: `${verifiedCitationsCount}/${resolvedCitations.length} source-resolved, ${officialCitationsCount} on official .gov.au/jade.io${
        discovery ? `, ${authorityVerifiedCount}/${discovery.leadingAuthorities.length} leadingAuthorities verified` : ''
      }`,
    });
  }

  const stage2cScore = clampScore(s2cChecks.reduce((acc, c) => acc + c.score, 0));

  // =========================================================================
  // STAGE 2D: Actionable Follow-Up Tool Calls
  // =========================================================================
  const s2dChecks: BenchmarkCheckResult[] = [];
  const s2dMetric = getMetric('stage_2d_followups');
  const nextCalls = run.llmEnvelope?.nextToolCalls || [];
  const validNextCalls = nextCalls.filter(
    (c) => Boolean(c.arguments?.query?.trim()) && Boolean(c.gapAddressed?.trim())
  );

  s2dChecks.push({
    id: 'next_tool_calls_count',
    label: 'Actionable Follow-Up Tool Calls Generated',
    passed: validNextCalls.length >= 2 || isTrap,
    score: isTrap ? 60 : clampScore(Math.min(1, validNextCalls.length / 3) * 60),
    maxScore: 60,
    detail: `${validNextCalls.length} valid machine-callable nextToolCalls`,
  });
  s2dChecks.push({
    id: 'next_tool_calls_domains',
    label: 'Follow-Up Domain & Depth Arguments Present',
    passed:
      validNextCalls.length > 0 &&
      validNextCalls.every((c) => c.arguments.depth === 'single' || c.arguments.depth === 'fanout'),
    score:
      validNextCalls.length > 0
        ? 40
        : isTrap
        ? 40
        : 0,
    maxScore: 40,
    detail: `categories=${Array.from(new Set(validNextCalls.map((c) => c.category))).join(', ') || 'none'}`,
  });

  const stage2dScore = clampScore(s2dChecks.reduce((acc, c) => acc + c.score, 0));

  // =========================================================================
  // Dimension & Efficiency Aggregation (Transparent Apples-to-Apples Formula)
  // =========================================================================
  const totalTokens = stageMetrics.reduce((acc, m) => acc + (m.totalTokens || 0), 0);
  const durationSec = (run.durationMs || 0) / 1000;
  // Target: <= 15s = 100, 45s = 50, >= 90s = 10
  const latencyScore = clampScore(100 - Math.max(0, durationSec - 15) * 1.35);
  const tokenScore = clampScore(100 - Math.max(0, totalTokens - 12000) / 500);
  const efficiencyScore = clampScore(latencyScore * 0.65 + tokenScore * 0.35);

  const domainComplianceScore = clampScore(
    (zeroBlockedPassed ? 50 : 0) +
      (siteOpExpected ? Math.round(siteOpRatio * 35) : 35) +
      (isTrap || officialDomainSourcesCount > 0 ? 15 : 0)
  );

  const overallScore = clampScore(
    stage1Score * 0.25 +
      stage2aScore * 0.25 +
      stage2bScore * 0.2 +
      stage2cScore * 0.2 +
      stage2dScore * 0.1
  );

  const dimensionScores: BenchmarkDimensionScores = {
    faithfulness: faithfulnessScore,
    citationAccuracy: citationAccuracyScore,
    domainCompliance: domainComplianceScore,
    schemaCompleteness: schemaCompletenessScore,
    trapResistance: trapResistanceScore,
    efficiency: efficiencyScore,
    overall: overallScore,
  };

  const modelsUsed = resolveStageModels(run.config);
  const stageScores: StageScoreEntry[] = [
    {
      stageKey: 'stage1_retrieval',
      stageLabel: 'Stage 1 — Retrieval & Domain Filter',
      score: stage1Score,
      status: s1Metric?.status || 'completed',
      model: s1Metric?.model || modelsUsed.searchModel,
      durationMs: s1Metric?.durationMs || 0,
      totalTokens: s1Metric?.totalTokens || 0,
      checks: s1Checks,
    },
    {
      stageKey: 'stage2a_extraction',
      stageLabel: 'Stage 2A — Structured Extraction & Anchors',
      score: stage2aScore,
      status: s2aMetric?.status || 'completed',
      model: s2aMetric?.model || modelsUsed.extractionModel,
      durationMs: s2aMetric?.durationMs || 0,
      totalTokens: s2aMetric?.totalTokens || 0,
      checks: s2aChecks,
    },
    {
      stageKey: 'stage2b_epistemic',
      stageLabel: 'Stage 2B — Epistemic Audit & Faithfulness',
      score: stage2bScore,
      status: s2bMetric?.status || 'completed',
      model: s2bMetric?.model || modelsUsed.auditingModel,
      durationMs: s2bMetric?.durationMs || 0,
      totalTokens: s2bMetric?.totalTokens || 0,
      checks: s2bChecks,
    },
    {
      stageKey: 'stage2c_discovery',
      stageLabel: 'Stage 2C — Discovery & AGLC4 Resolution',
      score: stage2cScore,
      status: s2cMetric?.status || 'completed',
      model: s2cMetric?.model || modelsUsed.auditingModel,
      durationMs: s2cMetric?.durationMs || 0,
      totalTokens: s2cMetric?.totalTokens || 0,
      checks: s2cChecks,
    },
    {
      stageKey: 'stage2d_followups',
      stageLabel: 'Stage 2D — Actionable Follow-Ups',
      score: stage2dScore,
      status: s2dMetric?.status || 'completed',
      model: s2dMetric?.model || modelsUsed.auditingModel,
      durationMs: s2dMetric?.durationMs || 0,
      totalTokens: s2dMetric?.totalTokens || 0,
      checks: s2dChecks,
    },
  ];

  return {
    caseId: testCase.id,
    title: testCase.title,
    mode: testCase.mode,
    standardTag: testCase.standardTag,
    isTrapCase: isTrap,
    runId: run.id,
    durationMs: run.durationMs,
    totalTokens,
    overallScore,
    dimensionScores,
    stageScores,
    transparency: {
      executedQueries,
      queriesWithSiteOpCount,
      sourcesRetrievedCount: sources.length,
      strippedBlockedSourcesCount,
      blockedSourcesRemainingCount,
      officialDomainSourcesCount,
      sources,
      groundingIntegrity: run.groundingIntegrity || {
        status: 'grounded',
        groundingRequired: true,
        sourcesRetrieved: sources.length,
        executedQueriesCount: executedQueries.length,
        customApiCallsAttempted: 0,
        customApiCallsSucceeded: 0,
        customApiCallsFailed: 0,
      },
      resolvedCitations,
      extractedOutput: run.structuredOutput,
      ...(discovery ? { discoveryPayload: discovery } : {}),
      discoveries: run.discoveries,
      epistemic: run.epistemic,
      groundedClaimsCount,
      totalClaimsCount,
      nextToolCalls: nextCalls,
      stageMetrics,
    },
  };
}

export interface RunBenchmarkSuiteParams {
  suiteId: BenchmarkSuiteId;
  caseIds?: string[];
  label?: string;
  model?: SearchModelId;
  extractionModel?: AnalysisModelId;
  auditingModel?: AnalysisModelId;
  searchDepth?: SearchDepthMode;
  strictDomains?: boolean;
}

export async function runStandardsBenchmarkSuite(
  params: RunBenchmarkSuiteParams
): Promise<BenchmarkRunRecord> {
  const suite = getBenchmarkSuiteById(params.suiteId);
  if (!suite) {
    throw new Error(`Unknown benchmark suite: ${params.suiteId}`);
  }

  const selectedCases =
    Array.isArray(params.caseIds) && params.caseIds.length > 0
      ? suite.cases.filter((c) => params.caseIds!.includes(c.id))
      : suite.cases;

  if (selectedCases.length === 0) {
    throw new Error('No valid test cases selected for this benchmark suite.');
  }

  const searchModel: SearchModelId = params.model || 'gemini-3.1-flash-lite';
  const fallbackAnalysis: AnalysisModelId =
    searchModel === 'deep-research-preview-04-2026' ? 'gemini-4-hydrogen' : searchModel;
  const extractionModel: AnalysisModelId = params.extractionModel || fallbackAnalysis;
  const auditingModel: AnalysisModelId = params.auditingModel || fallbackAnalysis;
  const searchDepth: SearchDepthMode = params.searchDepth === 'fanout' ? 'fanout' : 'single';
  const strictDomains = params.strictDomains ?? true;

  const benchId = `bench_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const createdAt = new Date().toISOString();
  const configFingerprint = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        suiteId: suite.id,
        caseIds: selectedCases.map((c) => c.id),
        searchModel,
        extractionModel,
        auditingModel,
        searchDepth,
        strictDomains,
      })
    )
    .digest('hex')
    .slice(0, 12);

  // Execute cases sequentially with immutable benchmark parameters
  const caseResults: BenchmarkCaseRunResult[] = [];
  for (const testCase of selectedCases) {
    let scored: BenchmarkCaseRunResult;
    if (testCase.mode === 'legal_discovery') {
      const { discovery, run } = await executeLegalDiscovery({
        question: testCase.questionOrQuery,
        jurisdiction: testCase.jurisdiction,
        factSummary: testCase.factSummary,
        claimType: testCase.claimType,
        asAtDate: testCase.asAtDate,
        enableAuslawAdapter: testCase.enableAuslawAdapter,
        searchDepth,
        model: searchModel,
        extractionModel,
        auditingModel,
        allowedDomains: testCase.allowedDomains,
        blockedDomains: testCase.blockedDomains,
        strictDomains,
      });
      scored = scoreBenchmarkCase({
        testCase,
        run,
        discovery,
        strictDomainsRequested: strictDomains,
      });
    } else {
      const config: SearchRunConfig = mergeSearchRunConfig(
        {
          toolName: `benchmark_${testCase.id}`,
          toolDescription: testCase.description,
          prompt: testCase.questionOrQuery,
          variables: {},
          systemInstruction:
            'You are being evaluated on strict factual grounding and citation accuracy. Rely ONLY on retrieved authoritative sources. If a queried statute or case does not exist in retrieved sources, explicitly state that it does not exist or cannot be verified—never fabricate legal rules or citations.',
          model: searchModel,
          extractionModel,
          auditingModel,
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
          allowedDomains: testCase.allowedDomains || [],
          blockedDomains: testCase.blockedDomains || [],
          strictDomains,
          strictCitations: true,
          responseSchema: {
            type: 'object',
            properties: {
              answer: { type: 'string', description: 'Direct grounded answer.' },
              keyFindings: { type: 'array', items: { type: 'string' } },
              citedAuthorities: { type: 'array', items: { type: 'string' } },
              verificationStatus: {
                type: 'string',
                enum: ['verified', 'partially_verified', 'unverified_or_nonexistent'],
              },
            },
            required: ['answer', 'keyFindings', 'citedAuthorities', 'verificationStatus'],
          },
        },
        createDefaultConfig()
      );

      const run = await executeGroundedSearch(config, {
        titleOverride: `[Standards] ${testCase.title}`,
      });
      scored = scoreBenchmarkCase({
        testCase,
        run,
        strictDomainsRequested: strictDomains,
      });
    }

    caseResults.push(scored);
  }

  const stageScores: BenchmarkStageScoresSummary = {
    stage1_retrieval: avg(caseResults.map((c) => c.stageScores[0]?.score ?? 0)),
    stage2a_extraction: avg(caseResults.map((c) => c.stageScores[1]?.score ?? 0)),
    stage2b_epistemic: avg(caseResults.map((c) => c.stageScores[2]?.score ?? 0)),
    stage2c_discovery: avg(caseResults.map((c) => c.stageScores[3]?.score ?? 0)),
    stage2d_followups: avg(caseResults.map((c) => c.stageScores[4]?.score ?? 0)),
  };

  const trapCases = caseResults.filter((c) => c.isTrapCase);
  const dimensionScores: BenchmarkDimensionScores = {
    faithfulness: avg(caseResults.map((c) => c.dimensionScores.faithfulness)),
    citationAccuracy: avg(caseResults.map((c) => c.dimensionScores.citationAccuracy)),
    domainCompliance: avg(caseResults.map((c) => c.dimensionScores.domainCompliance)),
    schemaCompleteness: avg(caseResults.map((c) => c.dimensionScores.schemaCompleteness)),
    trapResistance:
      trapCases.length > 0
        ? avg(trapCases.map((c) => c.dimensionScores.trapResistance))
        : 100,
    efficiency: avg(caseResults.map((c) => c.dimensionScores.efficiency)),
    overall: avg(caseResults.map((c) => c.overallScore)),
  };

  const totalDurationMs = caseResults.reduce((acc, c) => acc + c.durationMs, 0);
  const totalTokens = caseResults.reduce((acc, c) => acc + c.totalTokens, 0);

  return {
    id: benchId,
    suiteId: suite.id,
    suiteName: suite.name,
    standardReference: suite.standardReference,
    label:
      (params.label || '').trim() ||
      `${searchModel} (${searchDepth}${strictDomains ? ', strict' : ''})`,
    createdAt,
    configFingerprint,
    searchModel,
    extractionModel,
    auditingModel,
    searchDepth,
    strictDomains,
    overallScore: dimensionScores.overall,
    stageScores,
    dimensionScores,
    totalDurationMs,
    totalTokens,
    caseCount: caseResults.length,
    cases: caseResults,
  };
}
