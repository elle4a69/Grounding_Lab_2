import test from 'node:test';
import assert from 'node:assert/strict';
import {
  doesCandidateMatchTargetAuthority,
  enrichAndQuarantineWithAuslaw,
  inferJudicialTreatment,
  isJadeSearchResultsUrl,
  parseStatutoryAuthorityTarget,
  quarantineAndEnrichDiscoveryPayload,
  sanitizeQuarantinedAuthoritiesFromPayload,
  selectSubstantiveParagraph,
  type CitatorCheckEvidence,
} from './citatorEnricher.ts';
import { AuslawApiClient } from './auslawAdapter.ts';
import type { LegalDiscoveryPayload } from '../types/search.ts';

function makeSampleDiscoveryPayload(): LegalDiscoveryPayload {
  return {
    legalTerms: ['knowing assistance', 'fiduciary duty'],
    searchPhrases: ['"Barnes v Addy"', '"Farah Constructions"'],
    searchCombinations: ['"knowing assistance" AND "Farah Constructions"'],
    alternativeTerminology: ['second limb Barnes v Addy'],
    jurisdictions: ['nsw'],
    legislation: [],
    statutoryLineage: [],
    doctrines: ['Barnes v Addy knowing assistance'],
    defencesAndExceptions: ['laches'],
    limitationPeriods: ['6 years by analogy (Limitation Act 1969 (NSW))'],
    excludeTerms: ['criminal conspiracy'],
    leadingAuthorities: [
      {
        caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
        neutralCitation: '[2007] HCA 22',
        courtLevel: 'HCA',
        bindingStatus: 'unknown',
        verifiedInSources: false,
        officialDomainVerified: false,
      },
      {
        caseName: 'Vance v Meridian Pastoral Holdings Pty Ltd',
        neutralCitation: '[2019] HCA 887',
        courtLevel: 'HCA',
        bindingStatus: 'binding',
        verifiedInSources: false,
        officialDomainVerified: false,
      },
    ],
    factuallyRelevantQueries: ['"knowing assistance" "dishonest and fraudulent design"'],
    commentary: ['High Court rejected Royal Brunei in Farah Constructions.'],
    coverageGaps: [],
    nextToolCalls: [],
    claimType: 'equity',
    resolvedJurisdiction: 'nsw',
    causesOfAction: [],
    equitableInterests: [
      {
        id: 'EQI-001',
        name: 'Accessorial Liability (Barnes v Addy Second Limb)',
        interestType: 'personal',
        thresholdRequirements: ['Existing fiduciary duty'],
        elements: [
          {
            elementKey: 'ELM-001',
            label: 'Dishonest and fraudulent design',
            legalTest: 'Must establish a dishonest and fraudulent design on the part of the fiduciary.',
            burdenOfProof: 'plaintiff',
            standardOfProof: 'briginshaw_s140_2',
            requiredFactualPredicate: 'Deliberate diversion of confidential commercial opportunity',
            verifiedAuthorities: [
              {
                caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
                citation: '[2007] HCA 22',
                citatorVerified: false,
                judicialTreatment: 'unverified',
                bindingStatus: 'unknown',
              },
              {
                caseName: 'Thornton v Cobalt Trustees Ltd',
                citation: '[2021] NSWCA 944',
                citatorVerified: false,
                judicialTreatment: 'unverified',
                bindingStatus: 'unknown',
              },
            ],
          },
        ],
      },
    ],
    precedentLineage: [
      {
        authority: 'Barnes v Addy',
        citation: '(1874) LR Ch App 244',
        court: 'Court of Appeal in Chancery',
        year: '1874',
        role: 'foundational',
        proposition: 'Origin of two limbs of third-party liability.',
      },
      {
        authority: 'Fabricated Lineage Case',
        citation: '[2022] HCA 999',
        court: 'HCA',
        year: '2022',
        role: 'high_court_reception',
        proposition: 'Hallucinated proposition.',
      },
    ],
    jurisdictionalDivergences: [
      {
        topic: 'Knowing assistance standard',
        australianPosition: 'Requires dishonest and fraudulent design by the fiduciary (Farah Constructions).',
        divergentJurisdiction: 'United Kingdom',
        divergentPosition: 'Royal Brunei Airlines v Tan focuses solely on accessory dishonesty.',
        leadingAustralianAuthority: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd [2007] HCA 22',
        practicalImpact: 'Higher evidentiary threshold under Briginshaw / Evidence Act s 140(2).',
      },
    ],
    equitableBarsAndDefences: [
      {
        name: 'Laches',
        category: 'equitable_bar',
        appliesTo: ['Breach of fiduciary duty'],
        elementsOrTest: 'Unreasonable delay causing prejudice making relief unjust.',
        burdenOfProof: 'defendant',
        keyAuthorities: ['Orr v Ford (1989) 167 CLR 316'],
      },
    ],
    remediesAndPriorities: [
      {
        remedy: 'Account of profits vs Equitable compensation',
        nature: 'personal',
        electionRequired: true,
        doubleRecoveryBar: 'Plaintiff must elect between account of profits and equitable compensation.',
        statuteOrEquityBasis: 'Exclusive equitable jurisdiction',
      },
    ],
    statutoryOverlays: [
      {
        act: 'Evidence Act 1995 (NSW)',
        jurisdiction: 'nsw',
        sections: ['s 140(2)'],
        effectOnNonStatutoryClaim: 'Codifies Briginshaw standard for serious dishonesty allegations.',
      },
    ],
    limitationPeriodDetails: [
      {
        jurisdiction: 'nsw',
        claimOrDoctrine: 'Breach of fiduciary duty / knowing assistance',
        period: '6 years by statutory analogy or equitable laches',
        statuteOrEquitableRule: 'Limitation Act 1969 (NSW) s 23 / s 47',
        triggerEvent: 'Accrual of breach (postponed for fraud/concealment under s 55)',
        fraudOrConcealmentPostponement: 'Postponed until discovery of fraud under s 55',
        equitableLachesAnalogy: 'Equity applies 6-year statutory period by analogy unless fraud.',
      },
    ],
    quarantinedCitations: [],
  };
}

test('quarantineAndEnrichDiscoveryPayload enforces 100% quarantine of unverified citations across all authority arrays', () => {
  const citatorMap = new Map<string, CitatorCheckEvidence>([
    [
      '[2007] hca 22',
      {
        citation: '[2007] HCA 22',
        citatorVerified: true,
        judicialTreatment: 'followed',
        verifiedUrl: 'https://jade.io/article/67123',
        jadeArticleId: '67123',
        pinpointExcerpt: 'At [135], intermediate appellate courts should not depart from decisions of other intermediate appellate courts unless plainly wrong.',
        court: 'HCA',
      },
    ],
  ]);

  const result = quarantineAndEnrichDiscoveryPayload({
    payload: makeSampleDiscoveryPayload(),
    targetJurisdiction: 'nsw',
    resolvedCitations: [
      {
        kind: 'reported_case',
        raw: '(1874) LR Ch App 244',
        normalized: '(1874) LR Ch App 244',
        resolved: true,
        isOfficialDomain: true,
        isGovAu: false,
        isJadeIo: false,
        matchScore: 100,
        source: {
          index: 0,
          title: 'Barnes v Addy (1874) LR Ch App 244',
          domain: 'bailii.org',
          uri: 'https://www.bailii.org/uk/cases/UKLawRpCh/1874/244.html',
        },
      },
    ],
    sources: [
      {
        index: 0,
        title: 'Barnes v Addy (1874) LR Ch App 244',
        domain: 'bailii.org',
        uri: 'https://www.bailii.org/uk/cases/UKLawRpCh/1874/244.html',
        filterStatus: 'allowed',
        supportCount: 1,
      },
    ],
    citatorEvidenceMap: citatorMap,
  });

  // 1. leadingAuthorities: Farah survives with citator fields, fabricated [2019] HCA 887 is stripped
  assert.equal(result.payload.leadingAuthorities.length, 1);
  assert.equal(result.payload.leadingAuthorities[0].neutralCitation, '[2007] HCA 22');
  assert.equal(result.payload.leadingAuthorities[0].citatorVerified, true);
  assert.equal(result.payload.leadingAuthorities[0].bindingStatus, 'binding');
  assert.equal(result.payload.leadingAuthorities[0].jadeArticleId, '67123');
  assert.ok(result.payload.leadingAuthorities[0].pinpointExcerpt);

  // 2. precedentLineage: Barnes v Addy survives via official bailii.org (persuasive!), [2022] HCA 999 stripped
  assert.equal(result.payload.precedentLineage.length, 1);
  assert.equal(result.payload.precedentLineage[0].citation, '(1874) LR Ch App 244');
  assert.equal(result.payload.precedentLineage[0].bindingStatus, 'persuasive');

  // 3. elements[].verifiedAuthorities: Farah survives, fabricated [2021] NSWCA 944 stripped
  const elemAuths = result.payload.equitableInterests[0].elements[0].verifiedAuthorities;
  assert.equal(elemAuths.length, 1);
  assert.equal(elemAuths[0].citation, '[2007] HCA 22');

  // 4. All 3 fabricated citations quarantined into quarantinedCitations[] AND coverageGaps[] with reason: "unverified_citation"
  assert.equal(result.payload.quarantinedCitations.length, 3);
  assert.ok(result.payload.quarantinedCitations.every((q) => q.reason === 'unverified_citation'));
  const gapBlob = result.payload.coverageGaps.join('\n');
  assert.match(gapBlob, /\[2019\] HCA 887/);
  assert.match(gapBlob, /\[2021\] NSWCA 944/);
  assert.match(gapBlob, /\[2022\] HCA 999/);
  assert.match(gapBlob, /unverified_citation/);
});

test('inferJudicialTreatment deterministically prioritizes overruled > doubted > distinguished > applied > followed', () => {
  assert.equal(inferJudicialTreatment(['followed', 'overruled by HCA']), 'overruled');
  assert.equal(inferJudicialTreatment(['doubted in later case']), 'doubted');
  assert.equal(inferJudicialTreatment(['distinguished on facts']), 'distinguished');
  assert.equal(inferJudicialTreatment(['applied']), 'applied');
  assert.equal(inferJudicialTreatment(['followed']), 'followed');
  assert.equal(inferJudicialTreatment([]), 'unverified');
});

test('quarantineAndEnrichDiscoveryPayload handles non-string LLM citation, caseName, and courtLevel values without throwing', () => {
  const payload = makeSampleDiscoveryPayload();
  payload.leadingAuthorities = [
    {
      caseName: ['Farah', 'Constructions'] as unknown as string,
      neutralCitation: ['[2007] HCA 22'] as unknown as string,
      courtLevel: { name: 'HCA' } as unknown as string,
      bindingStatus: 'unknown',
      verifiedInSources: false,
      officialDomainVerified: false,
    },
    {
      caseName: 12345 as unknown as string,
      neutralCitation: { raw: '[2021] NSWCA 999' } as unknown as string,
      courtLevel: 99 as unknown as string,
      bindingStatus: 'unknown',
      verifiedInSources: false,
      officialDomainVerified: false,
    },
  ];

  const citatorMap = new Map<string, CitatorCheckEvidence>([
    [
      '[2007] hca 22',
      {
        citation: '[2007] HCA 22',
        citatorVerified: true,
        judicialTreatment: 'followed',
        verifiedUrl: 'https://jade.io/article/67123',
        jadeArticleId: '67123',
        court: ['HCA'] as unknown as string,
      },
    ],
  ]);

  assert.doesNotThrow(() => {
    const res = quarantineAndEnrichDiscoveryPayload({
      payload,
      targetJurisdiction: 'nsw',
      resolvedCitations: [],
      sources: [],
      citatorEvidenceMap: citatorMap,
    });
    assert.equal(res.payload.leadingAuthorities.length, 1);
    assert.equal(res.payload.leadingAuthorities[0].bindingStatus, 'binding');
  });
});

test('parseStatutoryAuthorityTarget detects CCA Schedule 2 / ACL and ignores case citations', () => {
  assert.deepEqual(
    parseStatutoryAuthorityTarget('Competition and Consumer Act 2010 (Cth) Schedule 2, s 18'),
    {
      act: 'Competition and Consumer Act 2010',
      jurisdiction: 'cth',
      schedule: 'Schedule 2',
      section: '18',
    }
  );
  assert.deepEqual(parseStatutoryAuthorityTarget('ACL ss 236-237'), {
    act: 'Competition and Consumer Act 2010',
    jurisdiction: 'cth',
    schedule: 'Schedule 2',
    section: '236',
  });
  assert.deepEqual(parseStatutoryAuthorityTarget('s 18', 'Australian Consumer Law'), {
    act: 'Competition and Consumer Act 2010',
    jurisdiction: 'cth',
    schedule: 'Schedule 2',
    section: '18',
  });
  assert.equal(
    parseStatutoryAuthorityTarget('[2007] HCA 22', 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd'),
    null
  );
});

test('doesCandidateMatchTargetAuthority rejects JADE search URLs, 2026 citing-case AustLII URLs, and mismatched titles', () => {
  assert.equal(isJadeSearchResultsUrl('https://jade.io/search/mnc=[2009]+HCA+25'), true);
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(2009) 238 CLR 304', caseName: 'Campbell v Backoffice Investments Pty Ltd' },
      { url: 'https://jade.io/search/Campbell' }
    ),
    false
  );
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(2009) 238 CLR 304', caseName: 'Campbell v Backoffice Investments Pty Ltd' },
      {
        url: 'https://www.austlii.edu.au/au/cases/vic/VSCA/2026/317.html',
        caseName: 'Henry Jones Food Co v Other',
      }
    ),
    false
  );
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(1992) 175 CLR 514', caseName: 'Wardley Australia Ltd v Western Australia' },
      {
        url: 'https://www.austlii.edu.au/au/cases/nsw/NSWSC/2026/1735.html',
        caseName: 'Wang v Cai',
      }
    ),
    false
  );
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(2009) 238 CLR 304', caseName: 'Campbell v Backoffice Investments Pty Ltd' },
      {
        url: 'https://www.austlii.edu.au/au/cases/cth/HCA/2009/25.html',
        caseName: 'Campbell v Backoffice Investments Pty Ltd',
      }
    ),
    true
  );
});

test('enrichAndQuarantineWithAuslaw verifies CCA/ACL via getLegislationSection and resolves CLR via searchCitation parallel MNC / JADE articleId', async () => {
  const citingCalls: string[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    const url = new URL(urlStr);

    if (url.pathname === '/api/legislation/section') {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, string>;
      if (body.act === 'Competition and Consumer Act 2010' && body.section === '18') {
        return new Response(
          JSON.stringify({
            ok: true,
            text: 'A person must not, in trade or commerce, engage in conduct that is misleading or deceptive.',
            url: 'https://www.legislation.gov.au/C2004A00109/latest/text',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: false, found: false }), { status: 404 });
    }

    if (url.pathname === '/api/citations/validate') {
      const cit = url.searchParams.get('citation') || '';
      if (cit === '(2009) 238 CLR 304') {
        // Simulate polluted citing-case 2026 VSCA URL
        return new Response(
          JSON.stringify({
            ok: true,
            valid: true,
            url: 'https://www.austlii.edu.au/au/cases/vic/VSCA/2026/317.html',
            case_name: 'Henry Jones Food Co v Example',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (cit === '(1992) 175 CLR 514') {
        return new Response(
          JSON.stringify({
            ok: true,
            valid: true,
            url: 'https://www.austlii.edu.au/au/cases/nsw/NSWSC/2026/1735.html',
            case_name: 'Wang v Cai',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (cit === '[2009] HCA 25') {
        return new Response(
          JSON.stringify({
            ok: true,
            valid: true,
            url: 'https://www.austlii.edu.au/au/cases/cth/HCA/2009/25.html',
            case_name: 'Campbell v Backoffice Investments Pty Ltd',
            court: 'HCA',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
    }

    if (url.pathname === '/api/citations/search') {
      const cit = url.searchParams.get('citation') || '';
      if (cit === '(2009) 238 CLR 304') {
        return new Response(
          JSON.stringify({
            ok: true,
            results: [
              {
                title: 'Campbell v Backoffice Investments Pty Ltd',
                neutralCitation: '[2009] HCA 25',
                court: 'HCA',
                year: 2009,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (cit === '(1992) 175 CLR 514') {
        return new Response(
          JSON.stringify({
            ok: true,
            results: [
              {
                title: 'Wardley Australia Ltd v Western Australia',
                article_id: '67304',
                court: 'HCA',
                year: 1992,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
    }

    if (url.pathname === '/api/jade/case/67304') {
      return new Response(
        JSON.stringify({
          ok: true,
          article_id: '67304',
          case_name: 'Wardley Australia Ltd v Western Australia',
          url: 'https://jade.io/article/67304',
          court: 'HCA',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (url.pathname === '/api/citations/citing-cases') {
      citingCalls.push(url.searchParams.get('caseName') || '');
      return new Response(
        JSON.stringify({ ok: true, results: [{ treatment: 'followed' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ ok: false }), { status: 404 });
  };

  const client = new AuslawApiClient({ baseUrl: 'http://127.0.0.1:9025', timeoutMs: 5000 }, fakeFetch);
  const payload = makeSampleDiscoveryPayload();
  payload.claimType = 'statutory';
  payload.leadingAuthorities = [
    {
      caseName: 'Campbell v Backoffice Investments Pty Ltd',
      neutralCitation: '(2009) 238 CLR 304',
      courtLevel: 'HCA',
      bindingStatus: 'unknown',
      verifiedInSources: false,
      officialDomainVerified: false,
    },
    {
      caseName: 'Wardley Australia Ltd v Western Australia',
      neutralCitation: '(1992) 175 CLR 514',
      courtLevel: 'HCA',
      bindingStatus: 'unknown',
      verifiedInSources: false,
      officialDomainVerified: false,
    },
  ];
  payload.precedentLineage = [];
  payload.equitableInterests = [];
  payload.causesOfAction = [
    {
      id: 'COA-001',
      name: 'Misleading or deceptive conduct (ACL s 18)',
      category: 'statutory',
      jurisdiction: 'cth',
      elements: [
        {
          elementKey: 'ELM-001',
          label: 'Misleading or deceptive conduct in trade or commerce',
          legalTest: 'Objective tendency to lead into error',
          burdenOfProof: 'plaintiff',
          standardOfProof: 'balance_of_probabilities',
          requiredFactualPredicate: 'Representation in commercial negotiations',
          verifiedAuthorities: [
            {
              caseName: 'Australian Consumer Law',
              citation: 'Competition and Consumer Act 2010 (Cth) Schedule 2, s 18',
              citatorVerified: false,
              judicialTreatment: 'unverified',
              bindingStatus: 'unknown',
            },
          ],
        },
      ],
    },
  ];
  payload.statutoryOverlays = [
    {
      act: 'Competition and Consumer Act 2010 (Cth)',
      jurisdiction: 'cth',
      sections: ['s 18'],
      effectOnNonStatutoryClaim: 'Statutory prohibition on misleading conduct.',
    },
  ];

  const result = await enrichAndQuarantineWithAuslaw({
    payload,
    targetJurisdiction: 'cth',
    resolvedCitations: [],
    sources: [],
    auslawClient: client,
    auslawReachable: true,
    requestedExplicitly: true,
    asAtDate: '2026-01-01',
  });

  // Statutory authority verified via getLegislationSection and NOT quarantined
  assert.equal(result.payload.causesOfAction[0].category, 'statutory');
  const aclAuth = result.payload.causesOfAction[0].elements[0].verifiedAuthorities[0];
  assert.equal(aclAuth.citatorVerified, true);
  assert.equal(aclAuth.verifiedUrl, 'https://www.legislation.gov.au/C2004A00109/latest/text');

  // Polluted 2026 VSCA/NSWSC URLs rejected and replaced by [2009] HCA 25 and JADE 67304
  assert.equal(result.payload.leadingAuthorities.length, 2);
  assert.equal(
    result.payload.leadingAuthorities[0].verifiedUrl,
    'https://www.austlii.edu.au/au/cases/cth/HCA/2009/25.html'
  );
  assert.equal(result.payload.leadingAuthorities[1].verifiedUrl, 'https://jade.io/article/67304');
  assert.equal(result.payload.leadingAuthorities[1].jadeArticleId, '67304');

  // getCitingCases must never be called with citing-case titles
  assert.ok(!citingCalls.includes('Henry Jones Food Co v Example'));
  assert.ok(!citingCalls.includes('Wang v Cai'));
  assert.ok(citingCalls.includes('Campbell v Backoffice Investments Pty Ltd'));
  assert.ok(citingCalls.includes('Wardley Australia Ltd v Western Australia'));

  // statutoryOverlays + enacted statutory authority verified
  assert.equal(result.adapterStatus.sectionsVerifiedAsAt, 2);
  assert.equal(result.payload.statutoryOverlays[0].asAtVerified, true);
});

test('parseStatutoryAuthorityTarget supports hyphenated sections, National Credit Code/NCC, Corporations Act, and all 9 Australian jurisdictions', () => {
  assert.deepEqual(
    parseStatutoryAuthorityTarget('A New Tax System (Goods and Services Tax) Act 1999 (Cth) s 9-5'),
    {
      act: 'A New Tax System (Goods and Services Tax) Act 1999',
      jurisdiction: 'cth',
      section: '9-5',
    }
  );
  assert.deepEqual(parseStatutoryAuthorityTarget('Income Tax Assessment Act 1997 (Cth) s 8-1'), {
    act: 'Income Tax Assessment Act 1997',
    jurisdiction: 'cth',
    section: '8-1',
  });
  assert.deepEqual(parseStatutoryAuthorityTarget('Taxation Administration Act 1953 (Cth) s 332-5'), {
    act: 'Taxation Administration Act 1953',
    jurisdiction: 'cth',
    section: '332-5',
  });
  assert.deepEqual(parseStatutoryAuthorityTarget('Corporations Act 2001 (Cth) s 180(1)'), {
    act: 'Corporations Act 2001',
    jurisdiction: 'cth',
    section: '180(1)',
  });
  assert.deepEqual(parseStatutoryAuthorityTarget('National Credit Code s 76'), {
    act: 'National Consumer Credit Protection Act 2009',
    schedule: 'Schedule 1',
    jurisdiction: 'cth',
    section: '76',
  });
  assert.deepEqual(parseStatutoryAuthorityTarget('NCC s 17'), {
    act: 'National Consumer Credit Protection Act 2009',
    schedule: 'Schedule 1',
    jurisdiction: 'cth',
    section: '17',
  });
  assert.deepEqual(parseStatutoryAuthorityTarget('Civil Liability Act 2002 (NSW) s 5B'), {
    act: 'Civil Liability Act 2002',
    jurisdiction: 'nsw',
    section: '5B',
  });
  assert.deepEqual(parseStatutoryAuthorityTarget('Wrongs Act 1958 (Vic) s 48'), {
    act: 'Wrongs Act 1958',
    jurisdiction: 'vic',
    section: '48',
  });
  assert.deepEqual(parseStatutoryAuthorityTarget('Property Law Act 1974 (Qld) s 59'), {
    act: 'Property Law Act 1974',
    jurisdiction: 'qld',
    section: '59',
  });
  assert.deepEqual(parseStatutoryAuthorityTarget('Transfer of Land Act 1893 (WA) s 68'), {
    act: 'Transfer of Land Act 1893',
    jurisdiction: 'wa',
    section: '68',
  });
  assert.deepEqual(parseStatutoryAuthorityTarget('Real Property Act 1886 (SA) s 69'), {
    act: 'Real Property Act 1886',
    jurisdiction: 'sa',
    section: '69',
  });
  assert.deepEqual(parseStatutoryAuthorityTarget('Land Titles Act 1980 (Tas) s 40'), {
    act: 'Land Titles Act 1980',
    jurisdiction: 'tas',
    section: '40',
  });
  assert.deepEqual(parseStatutoryAuthorityTarget('Civil Law (Wrongs) Act 2002 (ACT) s 43'), {
    act: 'Civil Law (Wrongs) Act 2002',
    jurisdiction: 'act',
    section: '43',
  });
  assert.deepEqual(parseStatutoryAuthorityTarget('Law Reform (Miscellaneous Provisions) Act 1956 (NT) s 16'), {
    act: 'Law Reform (Miscellaneous Provisions) Act 1956',
    jurisdiction: 'nt',
    section: '16',
  });
});

test('doesCandidateMatchTargetAuthority enforces strict two-side v party matching and court/reporter/year alignment', () => {
  // Rejects Briginshaw v Evans matching Briginshaw v Briginshaw (1938) 60 CLR 336
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(1938) 60 CLR 336', caseName: 'Briginshaw v Evans' },
      {
        caseName: 'Briginshaw v Briginshaw',
        reportedCitation: '(1938) 60 CLR 336',
        court: 'HCA',
        year: 1938,
      }
    ),
    false
  );

  // Accepts exact two-side match
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(1938) 60 CLR 336', caseName: 'Briginshaw v Briginshaw' },
      {
        caseName: 'Briginshaw v Briginshaw',
        reportedCitation: '(1938) 60 CLR 336',
        court: 'HCA',
        year: 1938,
      }
    ),
    true
  );

  // Rejects mismatched reported citation volume/page
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(1938) 60 CLR 336', caseName: 'Briginshaw v Briginshaw' },
      {
        caseName: 'Briginshaw v Briginshaw',
        reportedCitation: '(1938) 61 CLR 100',
        court: 'HCA',
        year: 1938,
      }
    ),
    false
  );

  // Rejects mismatched court for CLR
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(1938) 60 CLR 336', caseName: 'Briginshaw v Briginshaw' },
      {
        caseName: 'Briginshaw v Briginshaw',
        court: 'NSWSC',
        year: 1938,
      }
    ),
    false
  );
});

test('selectSubstantiveParagraph skips OCR/editorial/citator header lines', () => {
  const paragraphs = [
    { text: 'BarNet Jade' },
    { text: 'HIGH COURT OF AUSTRALIA' },
    { text: 'Catchwords: Evidence — Standard of proof — Civil proceedings.' },
    { text: '(1938) 60 CLR 336' },
    {
      text: 'The truth is that, when the law requires the proof of any fact, the tribunal must feel an actual persuasion of its occurrence or existence before it can be found.',
    },
  ];
  const selected = selectSubstantiveParagraph(paragraphs, ['persuasion']);
  assert.ok(selected?.includes('actual persuasion of its occurrence'));
});

test('enrichAndQuarantineWithAuslaw rejects JADE case_name failing two-side v match and skips boilerplate paragraphs', async () => {
  const fakeFetch: typeof fetch = async (input) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    const url = new URL(urlStr);

    if (url.pathname === '/api/citations/validate') {
      const cit = url.searchParams.get('citation') || '';
      if (cit === '(1938) 60 CLR 336') {
        return new Response(
          JSON.stringify({
            ok: true,
            valid: true,
            jade_article_id: '99901',
            case_name: 'Briginshaw v Briginshaw',
            court: 'HCA',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (cit === '[2007] HCA 22') {
        return new Response(
          JSON.stringify({
            ok: true,
            valid: true,
            jade_article_id: '99902',
            case_name: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
            court: 'HCA',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
    }

    if (url.pathname === '/api/jade/case/99901') {
      return new Response(
        JSON.stringify({
          ok: true,
          article_id: '99901',
          case_name: 'Briginshaw v Briginshaw',
          court: 'HCA',
          url: 'https://jade.io/article/99901',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (url.pathname === '/api/jade/case/99902') {
      return new Response(
        JSON.stringify({
          ok: true,
          article_id: '99902',
          case_name: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
          court: 'HCA',
          url: 'https://jade.io/article/99902',
          paragraphs: [
            { text: 'HIGH COURT OF AUSTRALIA' },
            { text: 'Catchwords: Equity — Fiduciary duties — Knowing assistance.' },
            {
              text: 'Intermediate appellate courts and trial judges in Australia should not depart from decisions in intermediate appellate courts in another jurisdiction unless convinced that the interpretation is plainly wrong.',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (url.pathname === '/api/citations/citing-cases') {
      return new Response(JSON.stringify({ ok: true, results: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ ok: false }), { status: 404 });
  };

  const client = new AuslawApiClient({ baseUrl: 'http://127.0.0.1:9025', timeoutMs: 5000 }, fakeFetch);
  const payload = makeSampleDiscoveryPayload();
  payload.equitableInterests = [];
  payload.precedentLineage = [];
  payload.leadingAuthorities = [
    {
      caseName: 'Briginshaw v Evans',
      neutralCitation: '(1938) 60 CLR 336',
      courtLevel: 'HCA',
      bindingStatus: 'unknown',
      verifiedInSources: false,
      officialDomainVerified: false,
    },
    {
      caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
      neutralCitation: '[2007] HCA 22',
      courtLevel: 'HCA',
      bindingStatus: 'unknown',
      verifiedInSources: false,
      officialDomainVerified: false,
    },
  ];

  const result = await enrichAndQuarantineWithAuslaw({
    payload,
    targetJurisdiction: 'cth',
    resolvedCitations: [],
    sources: [],
    auslawClient: client,
    auslawReachable: true,
    requestedExplicitly: true,
  });

  // Briginshaw v Evans must be quarantined (not verified against Briginshaw v Briginshaw)
  assert.equal(result.payload.leadingAuthorities.length, 1);
  assert.equal(
    result.payload.leadingAuthorities[0].caseName,
    'Farah Constructions Pty Ltd v Say-Dee Pty Ltd'
  );
  assert.ok(
    result.payload.leadingAuthorities[0].pinpointExcerpt?.includes(
      'Intermediate appellate courts and trial judges in Australia'
    )
  );
  assert.ok(
    result.payload.quarantinedCitations?.some((q) => q.caseName === 'Briginshaw v Evans')
  );
});

test('enrichAndQuarantineWithAuslaw sets Statute (<Jur>), passes schedule to extractSections, fetches 60 JADE paragraphs using proposition keywords, and weights citing court hierarchy', async () => {
  let capturedJadeMaxParagraphs = 0;
  let capturedExtractSchedule: string | undefined;

  const fakeFetch: typeof fetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    const url = new URL(urlStr);

    if (url.pathname === '/api/legislation/section') {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, string>;
      if (body.act === 'Competition and Consumer Act 2010' && body.section === '18') {
        return new Response(
          JSON.stringify({
            ok: true,
            text: 'A person must not, in trade or commerce, engage in conduct that is misleading or deceptive.',
            source_url: 'https://www.legislation.gov.au/C2004A00109/latest/text',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: false, found: false }), { status: 404 });
    }

    if (url.pathname === '/v1/extract-sections') {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      capturedExtractSchedule = typeof body.schedule === 'string' ? body.schedule : undefined;
      return new Response(
        JSON.stringify({
          ok: true,
          sections: [{ section: '18', found: true, text: 'Misleading conduct prohibition.' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (url.pathname === '/api/citations/validate') {
      const cit = url.searchParams.get('citation') || '';
      if (cit === '[2007] HCA 22') {
        return new Response(
          JSON.stringify({
            ok: true,
            valid: true,
            jade_article_id: '77701',
            case_name: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
            court: 'HCA',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (cit === '[2015] VSC 100') {
        return new Response(
          JSON.stringify({
            ok: true,
            valid: true,
            url: 'https://www.austlii.edu.au/au/cases/vic/VSC/2015/100.html',
            case_name: 'Example Negatively Treated Case',
            court: 'VSC',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
    }

    if (url.pathname === '/api/jade/case/77701') {
      capturedJadeMaxParagraphs = Number(url.searchParams.get('max_paragraphs') || '0');
      return new Response(
        JSON.stringify({
          ok: true,
          article_id: '77701',
          case_name: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
          court: 'HCA',
          url: 'https://jade.io/article/77701',
          paragraphs: [
            { text: 'On 14 March 2001 the parties entered into a joint venture agreement concerning property in Burwood.' },
            { text: 'To establish knowing assistance under the second limb, there must be a dishonest and fraudulent design on the part of the fiduciary.' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (url.pathname === '/api/citations/citing-cases') {
      const name = url.searchParams.get('caseName') || '';
      if (name.includes('Farah')) {
        return new Response(
          JSON.stringify({
            ok: true,
            results: [
              { court: 'FCAFC', citation: '[2018] FCAFC 10', treatment: 'applied' },
              { court: 'NSWCA', citation: '[2019] NSWCA 20', treatment: 'followed' },
              { court: 'VSC', citation: '[2020] VSC 30', treatment: 'doubted' },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          results: [{ court: 'VSCA', citation: '[2021] VSCA 55', treatment: 'overruled' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ ok: false }), { status: 404 });
  };

  const client = new AuslawApiClient({ baseUrl: 'http://127.0.0.1:9025', timeoutMs: 5000 }, fakeFetch);
  const payload = makeSampleDiscoveryPayload();
  payload.leadingAuthorities = [
    {
      caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
      neutralCitation: '[2007] HCA 22',
      courtLevel: 'HCA',
      bindingStatus: 'unknown',
      verifiedInSources: false,
      officialDomainVerified: false,
    },
    {
      caseName: 'Example Negatively Treated Case',
      neutralCitation: '[2015] VSC 100',
      courtLevel: 'VSC',
      bindingStatus: 'unknown',
      verifiedInSources: false,
      officialDomainVerified: false,
    },
  ];
  payload.precedentLineage = [];
  payload.causesOfAction = [
    {
      id: 'COA-001',
      name: 'Misleading conduct',
      category: 'statutory',
      jurisdiction: 'cth',
      elements: [
        {
          elementKey: 'ELM-001',
          label: 'Statutory prohibition',
          legalTest: 'Misleading or deceptive conduct in trade or commerce',
          burdenOfProof: 'plaintiff',
          standardOfProof: 'balance_of_probabilities',
          requiredFactualPredicate: 'Representation in trade',
          verifiedAuthorities: [
            {
              caseName: 'Australian Consumer Law',
              citation: 'Competition and Consumer Act 2010 (Cth) Schedule 2, s 18',
              citatorVerified: false,
              judicialTreatment: 'unverified',
              bindingStatus: 'unknown',
            },
          ],
        },
      ],
    },
  ];
  payload.statutoryOverlays = [
    {
      act: 'Competition and Consumer Act 2010 (Cth) Schedule 2',
      jurisdiction: 'cth',
      sections: ['Pt 2-1'],
      effectOnNonStatutoryClaim: 'Statutory overlay.',
    },
  ];
  payload.equitableBarsAndDefences = [
    {
      name: 'Laches',
      category: 'equitable_bar',
      appliesTo: ['Breach of fiduciary duty'],
      elementsOrTest: 'Unreasonable delay.',
      burdenOfProof: 'defendant',
      keyAuthorities: ['Farah Constructions Pty Ltd v Say-Dee Pty Ltd', 'Unverified Fake Case [2024] HCA 999'],
    },
  ];

  const result = await enrichAndQuarantineWithAuslaw({
    payload,
    targetJurisdiction: 'vic',
    resolvedCitations: [],
    sources: [],
    auslawClient: client,
    auslawReachable: true,
    requestedExplicitly: true,
    asAtDate: '2026-01-01',
  });

  // Statutory authority gets Statute (Cth), binding, followed
  const statAuth = result.payload.causesOfAction[0].elements[0].verifiedAuthorities[0];
  assert.equal(statAuth.courtLevel, 'Statute (Cth)');
  assert.equal(statAuth.bindingStatus, 'binding');
  assert.equal(statAuth.judicialTreatment, 'followed');
  assert.equal(capturedExtractSchedule, 'Schedule 2');
  assert.ok(result.adapterStatus.sectionsVerifiedAsAt >= 2);

  // JADE fetched 60 paragraphs and selected the doctrinal principle paragraph instead of paragraph 1 facts
  assert.equal(capturedJadeMaxParagraphs, 60);
  assert.equal(result.payload.leadingAuthorities.length, 1);
  assert.equal(result.payload.leadingAuthorities[0].judicialTreatment, 'applied');
  assert.ok(
    result.payload.leadingAuthorities[0].pinpointExcerpt?.includes('dishonest and fraudulent design')
  );

  // Unverified string scrubbed from equitableBarsAndDefences[].keyAuthorities
  assert.deepEqual(result.payload.equitableBarsAndDefences[0].keyAuthorities, [
    'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
  ]);
});

test('quarantineAndEnrichDiscoveryPayload retains linked distinguished authorities while pruning overruled or doubted orphans', () => {
  const payload = makeSampleDiscoveryPayload();
  payload.causesOfAction = [];
  payload.equitableInterests = [];
  payload.precedentLineage = [];
  payload.equitableBarsAndDefences = [];
  payload.leadingAuthorities = [
    {
      caseName: 'Linked Distinguished Authority',
      neutralCitation: '[2016] HCA 10',
      courtLevel: 'HCA',
      bindingStatus: 'binding',
      verifiedInSources: true,
      officialDomainVerified: true,
    },
    {
      caseName: 'Orphan Doubted Authority',
      neutralCitation: '[2014] NSWCA 20',
      courtLevel: 'NSWCA',
      bindingStatus: 'binding',
      verifiedInSources: true,
      officialDomainVerified: true,
    },
  ];

  const citatorMap = new Map<string, CitatorCheckEvidence>([
    [
      '[2016] hca 10',
      {
        citation: '[2016] HCA 10',
        citatorVerified: true,
        judicialTreatment: 'distinguished',
        verifiedUrl: 'https://jade.io/article/10001',
        jadeArticleId: '10001',
        court: 'HCA',
      },
    ],
    [
      '[2014] nswca 20',
      {
        citation: '[2014] NSWCA 20',
        citatorVerified: true,
        judicialTreatment: 'doubted',
        verifiedUrl: 'https://jade.io/article/10002',
        jadeArticleId: '10002',
        court: 'NSWCA',
      },
    ],
  ]);

  const result = quarantineAndEnrichDiscoveryPayload({
    payload,
    targetJurisdiction: 'nsw',
    resolvedCitations: [],
    sources: [],
    citatorEvidenceMap: citatorMap,
  });

  assert.equal(result.payload.leadingAuthorities.length, 1);
  assert.equal(result.payload.leadingAuthorities[0].neutralCitation, '[2016] HCA 10');
  assert.equal(result.payload.leadingAuthorities[0].judicialTreatment, 'distinguished');
});

test('doesCandidateMatchTargetAuthority normalizes court objects/descriptive strings and allows pre-1987 CLR UKPC + optional year prefix', () => {
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '[2007] HCA 22', caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd' },
      {
        caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
        court: { code: 'HCA', name: 'High Court of Australia' },
      }
    ),
    true
  );

  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '[2007] HCA 22', caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd' },
      {
        caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
        court: 'High Court of Australia',
      }
    ),
    true
  );

  // Pre-Australia Act 1986 CLR report from Privy Council (1977)
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(1977) 180 CLR 266', caseName: 'Sample Pre-1987 Case v Crown' },
      {
        caseName: 'Sample Pre-1987 Case v Crown',
        court: 'UKPC',
        reportedCitation: '180 CLR 266',
        year: 1977,
      }
    ),
    true
  );

  // Strict neutral citation [1977] HCA 40 still rejects UKPC neutral citation
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '[1977] HCA 40', caseName: 'Sample Pre-1987 Case v Crown' },
      {
        caseName: 'Sample Pre-1987 Case v Crown',
        court: 'UKPC',
        neutralCitation: '[1977] UKPC 40',
      }
    ),
    false
  );
});

test('enrichAndQuarantineWithAuslaw verifies hitParallelMnc past JADE search URL, falls back to caseName+citation, and counts sectionsVerifiedAsAt without asAtDate', async () => {
  const seenValidateCalls: Array<{ citation: string; jadeOnly: string }> = [];
  const seenSectionCalls: Array<{ act: string; section?: string; schedule?: string; jurisdiction?: string; as_at?: string }> = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const urlStr = String(input);
    if (urlStr.includes('/api/citations/validate')) {
      const u = new URL(urlStr);
      const cit = u.searchParams.get('citation') || '';
      const jadeOnly = u.searchParams.get('jade_only') || 'false';
      seenValidateCalls.push({ citation: cit, jadeOnly });

      if (cit === '[2005] HCA 55') {
        return new Response(
          JSON.stringify({
            ok: true,
            valid: true,
            case_name: 'Alpha Holdings Pty Ltd v Beta Corp',
            court: { code: 'HCA', name: 'High Court of Australia' },
            canonical_url: 'https://jade.io/article/55001',
            article_id: '55001',
          }),
          { status: 200 }
        );
      }
      if (cit === 'Gamma Ltd v Delta Pty Ltd (2012) 246 CLR 100') {
        return new Response(
          JSON.stringify({
            ok: true,
            valid: true,
            case_name: 'Gamma Ltd v Delta Pty Ltd',
            court: 'High Court of Australia',
            canonical_url: 'https://jade.io/article/55002',
            citation: '(2012) 246 CLR 100',
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ ok: false, valid: false }), { status: 200 });
    }

    if (urlStr.includes('/api/citations/search')) {
      const u = new URL(urlStr);
      const cit = u.searchParams.get('citation') || '';
      if (cit === '(2005) 222 CLR 1') {
        return new Response(
          JSON.stringify({
            ok: true,
            results: [
              {
                case_name: 'Alpha Holdings Pty Ltd v Beta Corp',
                neutral_citation: '[2005] HCA 55',
                reported_citation: '(2005) 222 CLR 1',
                url: 'https://jade.io/search/2005+222+CLR+1',
                court: 'HCA',
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ ok: true, results: [] }), { status: 200 });
    }

    if (urlStr.includes('/api/legislation/section')) {
      const body = JSON.parse(String(init?.body || '{}')) as {
        act: string;
        section?: string;
        schedule?: string;
        jurisdiction?: string;
        as_at?: string;
      };
      seenSectionCalls.push(body);
      return new Response(
        JSON.stringify({
          ok: true,
          found: true,
          text: `Enacted text for ${body.act} s ${body.section}`,
          source_url: 'https://www.legislation.gov.au/C2004A00818/latest/text',
        }),
        { status: 200 }
      );
    }

    if (urlStr.includes('/api/citations/citing-cases')) {
      return new Response(JSON.stringify({ ok: true, results: [] }), { status: 200 });
    }

    return new Response(JSON.stringify({ ok: false }), { status: 404 });
  };

  const client = new AuslawApiClient({ baseUrl: 'http://127.0.0.1:9025', timeoutMs: 5000 }, mockFetch);
  const payload = makeSampleDiscoveryPayload();
  payload.causesOfAction = [];
  payload.equitableInterests = [];
  payload.precedentLineage = [];
  payload.equitableBarsAndDefences = [];
  payload.leadingAuthorities = [
    {
      caseName: 'Alpha Holdings Pty Ltd v Beta Corp',
      neutralCitation: '(2005) 222 CLR 1',
      courtLevel: 'HCA',
      bindingStatus: 'unknown',
      verifiedInSources: false,
      officialDomainVerified: false,
    },
    {
      caseName: 'Gamma Ltd v Delta Pty Ltd',
      neutralCitation: '(2012) 246 CLR 100',
      courtLevel: 'HCA',
      bindingStatus: 'unknown',
      verifiedInSources: false,
      officialDomainVerified: false,
    },
  ];
  payload.statutoryOverlays = [
    {
      act: 'Corporations Act 2001 (Cth)',
      jurisdiction: 'cth',
      sections: ['s 180', 's 181'],
      effectOnNonStatutoryClaim: 'Statutory directors duties overlay.',
    },
  ];
  payload.legislation = [
    {
      act: 'Corporations Act 2001 (Cth)',
      sections: ['s 180', 's 1317E'],
    },
  ];

  const { payload: enriched, adapterStatus } = await enrichAndQuarantineWithAuslaw({
    payload,
    targetJurisdiction: 'cth',
    resolvedCitations: [],
    sources: [],
    auslawClient: client,
    auslawReachable: true,
    requestedExplicitly: true,
  });

  assert.equal(enriched.leadingAuthorities.length, 2);
  assert.equal(enriched.leadingAuthorities[0].verifiedUrl, 'https://jade.io/article/55001');
  assert.equal(enriched.leadingAuthorities[1].verifiedUrl, 'https://jade.io/article/55002');
  // Reported citations should only call jade_only=true (never jade_only=false)
  assert.ok(seenValidateCalls.every((c) => c.jadeOnly === 'true'));
  // Deduplicated across statutoryOverlays (180, 181) and legislation (180, 1317E) => 3 unique sections
  assert.equal(seenSectionCalls.length, 3);
  assert.equal(adapterStatus.sectionsVerifiedAsAt, 3);
  assert.equal(enriched.statutoryOverlays[0].asAtVerified, true);
});

test('sanitizeQuarantinedAuthoritiesFromPayload scrubs genuinely quarantined authorities while exempting verified ones and preserving gaps', () => {
  const payload = makeSampleDiscoveryPayload();
  payload.equitableInterests[0].elements[0].verifiedAuthorities =
    payload.equitableInterests[0].elements[0].verifiedAuthorities.filter(
      (a) => a.citation !== '[2021] NSWCA 944'
    );
  payload.leadingAuthorities = [
    {
      caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
      neutralCitation: '[2007] HCA 22',
      courtLevel: 'HCA',
      bindingStatus: 'binding',
      verifiedInSources: true,
      officialDomainVerified: true,
    },
  ];
  payload.quarantinedCitations = [
    {
      citation: '[2021] NSWCA 944',
      caseName: 'Thornton v Cobalt Trustees Ltd',
      sourceField: 'equitableInterests',
      reason: 'unverified_citation',
      detail: 'Unverified.',
    },
    {
      citation: '[2007] HCA 22',
      caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
      sourceField: 'duplicate_field',
      reason: 'unverified_citation',
      detail: 'Survived elsewhere.',
    },
  ];
  payload.coverageGaps = ['[unverified_citation] Quarantined Thornton v Cobalt Trustees Ltd [2021] NSWCA 944'];
  payload.commentary = [
    'Confirmed in Farah Constructions Pty Ltd v Say-Dee Pty Ltd [2007] HCA 22.',
    'Also discussed in Thornton v Cobalt Trustees Ltd [2021] NSWCA 944.',
  ];
  payload.jurisdictionalDivergences[0].australianPosition =
    'Requires dishonest design (Thornton v Cobalt Trustees Ltd [2021] NSWCA 944) per Farah Constructions.';
  payload.resolvedCitations = [
    {
      kind: 'neutral_case',
      raw: '[2021] NSWCA 944',
      normalized: '[2021] NSWCA 944',
      resolved: false,
      isOfficialDomain: false,
      isGovAu: false,
      isJadeIo: false,
      matchScore: 0,
    },
    {
      kind: 'neutral_case',
      raw: '[2007] HCA 22',
      normalized: '[2007] HCA 22',
      resolved: true,
      isOfficialDomain: true,
      isGovAu: false,
      isJadeIo: true,
      matchScore: 100,
    },
  ];

  const epistemic = {
    confidence: 'medium' as const,
    confidenceRationale: 'Grounded in Farah Constructions; unverified Thornton v Cobalt Trustees Ltd [2021] NSWCA 944 excluded.',
    coverageGaps: [],
    conflicts: [],
    dataFreshness: {
      newestDate: '2026-01-01',
      oldestDate: '2007-01-01',
      summary: 'Includes [2021] NSWCA 944 and [2007] HCA 22.',
    },
  };

  const sanitized = sanitizeQuarantinedAuthoritiesFromPayload(payload, epistemic);

  assert.ok(!/Thornton|Cobalt|\[2021\] NSWCA 944/i.test(sanitized.commentary.join(' ')));
  assert.match(sanitized.commentary[0], /Farah Constructions/);
  assert.ok(!/Thornton|\[2021\] NSWCA 944/i.test(sanitized.jurisdictionalDivergences[0].australianPosition));
  assert.match(sanitized.jurisdictionalDivergences[0].australianPosition, /Farah Constructions/);
  assert.equal(sanitized.resolvedCitations?.length, 1);
  assert.equal(sanitized.resolvedCitations?.[0].normalized, '[2007] HCA 22');
  assert.ok(!/Thornton|\[2021\] NSWCA 944/i.test(epistemic.confidenceRationale));
  assert.ok(!/\[2021\] NSWCA 944/i.test(epistemic.dataFreshness.summary));
  assert.equal(sanitized.quarantinedCitations.length, 2);
  assert.equal(sanitized.coverageGaps.length, 1);
});

test('AuslawApiClient.health keeps injected mock fetchImpl isolated without shared caching', async () => {
  let calls = 0;
  const mockFetch: typeof fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ ok: calls === 1 }), { status: calls === 1 ? 200 : 503 });
  };
  const client = new AuslawApiClient({ baseUrl: 'http://127.0.0.1:9025', timeoutMs: 5000 }, mockFetch);
  const first = await client.health();
  const second = await client.health();
  assert.equal(first.ok, true);
  assert.equal(second.ok, false);
  assert.equal(calls, 2);
});

test('doesCandidateMatchTargetAuthority handles bare citation/court titles, semicolon captions, dynamic initialisms, and 1-edit-distance typos', () => {
  // 1. Bare citation / court / date candTitle should not reject
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '[2007] HCA 22', caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd' },
      {
        citation: '[2007] HCA 22',
        court: 'HCA',
        title: 'High Court of Australia [2007] HCA 22 24 May 2007',
      }
    ),
    true
  );
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '[2007] HCA 22', caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd' },
      {
        citation: '[2007] HCA 22',
        title: 'JADE Article 12345 [2007] HCA 22',
      }
    ),
    true
  );

  // 2. Semicolon-joined case captions
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '[2015] HCA 10', caseName: 'Alpha Pty Ltd v Beta Corp; Gamma Ltd v Delta Inc' },
      {
        citation: '[2015] HCA 10',
        caseName: 'Gamma Ltd v Delta Inc',
      }
    ),
    true
  );

  // 3. Dynamic initialism matching (bidirectional, no hardcoded table)
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '[2019] FCA 100', caseName: 'ACCC v Apex Holdings Pty Ltd' },
      {
        citation: '[2019] FCA 100',
        caseName: 'Australian Competition and Consumer Commission v Apex Holdings Pty Ltd',
      }
    ),
    true
  );
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '[2018] HCA 30', caseName: 'Australian Securities and Investments Commission v Kobelt' },
      {
        citation: '[2018] HCA 30',
        caseName: 'ASIC v Kobelt',
      }
    ),
    true
  );
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '[2016] HCA 20', caseName: 'FCT v Example Pty Ltd' },
      {
        citation: '[2016] HCA 20',
        caseName: 'Federal Commissioner of Taxation v Example Pty Ltd',
      }
    ),
    true
  );
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '[2017] HCA 15', caseName: 'Garcia v National Australia Bank' },
      {
        citation: '[2017] HCA 15',
        caseName: 'Garcia v NAB',
      }
    ),
    true
  );

  // 4. 1-edit-distance surname typo tolerance when opposing side matches and year within +-1
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(2003) 215 CLR 1', caseName: 'Smith v Wright' },
      {
        citation: '(2003) 215 CLR 1',
        year: 2003,
        caseName: 'Smith v Wight',
      }
    ),
    true
  );
  // Rejects when year differs by > 1
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(2003) 215 CLR 1', caseName: 'Smith v Wright' },
      {
        citation: '(2010) 240 CLR 1',
        year: 2010,
        caseName: 'Smith v Wight',
      }
    ),
    false
  );
});

test('quarantineAndEnrichDiscoveryPayload applies Post-Citator Doctrinal Coherence Guard and exempts Briginshaw', () => {
  const payload = makeSampleDiscoveryPayload();
  payload.causesOfAction = [
    {
      id: 'COA-001',
      name: 'Negligent Misstatement',
      category: 'tort',
      jurisdiction: 'nsw',
      elements: [
        {
          elementKey: 'ELM-001',
          label: 'Duty of care for pure economic loss',
          legalTest: 'Reasonable reliance and assumption of responsibility in commercial advice',
          burdenOfProof: 'plaintiff',
          standardOfProof: 'balance_of_probabilities',
          requiredFactualPredicate: 'Reliance on financial representation',
          verifiedAuthorities: [
            {
              caseName: 'OffTopic Criminal Case',
              citation: '[2018] HCA 5',
              citatorVerified: false,
              judicialTreatment: 'unverified',
              bindingStatus: 'unknown',
            },
          ],
        },
        {
          elementKey: 'ELM-002',
          label: 'Fraudulent dishonesty',
          legalTest: 'Clear and cogent proof of deliberate deception',
          burdenOfProof: 'plaintiff',
          standardOfProof: 'briginshaw_s140_2',
          requiredFactualPredicate: 'Intentional falsification',
          verifiedAuthorities: [
            {
              caseName: 'Briginshaw v Briginshaw',
              citation: '(1938) 60 CLR 336',
              citatorVerified: false,
              judicialTreatment: 'unverified',
              bindingStatus: 'unknown',
            },
          ],
        },
      ],
    },
  ];

  const citatorMap = new Map<string, CitatorCheckEvidence>();
  citatorMap.set('[2007] hca 22', {
    citation: '[2007] HCA 22',
    citatorVerified: true,
    judicialTreatment: 'followed',
    verifiedUrl: 'https://jade.io/article/100',
    jadeArticleId: '100',
    caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
  });
  citatorMap.set('(1874) lr ch app 244', {
    citation: '(1874) LR Ch App 244',
    citatorVerified: true,
    judicialTreatment: 'followed',
    verifiedUrl: 'https://www.bailii.org/uk/cases/UKLawRpCh/1874/244.html',
    caseName: 'Barnes v Addy',
  });
  citatorMap.set('[2018] hca 5', {
    citation: '[2018] HCA 5',
    citatorVerified: true,
    judicialTreatment: 'followed',
    verifiedUrl: 'https://jade.io/article/200',
    jadeArticleId: '200',
    caseName: 'OffTopic Criminal Case',
    jadeDoctrinalText:
      'Criminal law sentencing appeal concerning statutory mandatory minimum imprisonment terms for firearms trafficking offences and parole eligibility under federal criminal sentencing legislation without any civil or tortious component whatsoever.',
  });
  citatorMap.set('(1938) 60 clr 336', {
    citation: '(1938) 60 CLR 336',
    citatorVerified: true,
    judicialTreatment: 'followed',
    verifiedUrl: 'https://jade.io/article/300',
    jadeArticleId: '300',
    caseName: 'Briginshaw v Briginshaw',
    jadeDoctrinalText:
      'Matrimonial causes petition for dissolution of marriage on ground of adultery, standard of satisfaction required by tribunal of fact according to the gravity of the matter alleged in civil proceedings.',
  });

  const res = quarantineAndEnrichDiscoveryPayload({
    payload,
    targetJurisdiction: 'nsw',
    resolvedCitations: [],
    sources: [],
    citatorEvidenceMap: citatorMap,
  });

  // OffTopic Criminal Case omitted due to doctrinal mismatch, NOT quarantined
  assert.equal(res.payload.causesOfAction[0].elements[0].verifiedAuthorities.length, 0);
  assert.ok(
    res.payload.coverageGaps.some((g) => g.includes('[doctrinal_mismatch]') && g.includes('[2018] HCA 5'))
  );
  assert.ok(
    !res.payload.quarantinedCitations.some((q) => q.citation === '[2018] HCA 5'),
    'doctrinal_mismatch should not be added to quarantinedCitations'
  );
  // Briginshaw exempted under briginshaw_s140_2
  assert.equal(res.payload.causesOfAction[0].elements[1].verifiedAuthorities.length, 1);
});

test('sanitizeQuarantinedAuthoritiesFromPayload protects parenthetical Act titles and cleans dangling prepositions', () => {
  const payload = makeSampleDiscoveryPayload();
  payload.quarantinedCitations = [
    {
      citation: '[2021] NSWCA 945',
      caseName: 'System v Cobalt Trustees Ltd',
      sourceField: 'leadingAuthorities',
      reason: 'unverified_citation',
      detail: 'Unverified',
    },
  ];
  payload.remediesAndPriorities = [
    {
      remedy: 'GST adjustment governed by System v Cobalt Trustees Ltd [2021] NSWCA 945.',
      nature: 'personal',
      statuteOrEquityBasis: 'A New Tax System (Goods and Services Tax) Act 1999 (Cth) s 9-5',
      quantifiedLedgerApplication:
        'Tax credit under A New Tax System (Goods and Services Tax) Act 1999 (Cth) s 9-5; remoteness under System v Cobalt Trustees Ltd [2021] NSWCA 945.',
    },
  ];

  const sanitized = sanitizeQuarantinedAuthoritiesFromPayload(payload);
  assert.match(
    sanitized.remediesAndPriorities[0].statuteOrEquityBasis,
    /A New Tax System \(Goods and Services Tax\) Act 1999 \(Cth\) s 9-5/
  );
  assert.match(
    sanitized.remediesAndPriorities[0].quantifiedLedgerApplication || '',
    /A New Tax System \(Goods and Services Tax\) Act 1999 \(Cth\) s 9-5/
  );
  assert.ok(!/Cobalt|\[2021\] NSWCA 945/i.test(sanitized.remediesAndPriorities[0].remedy));
  assert.ok(!/governed by\./i.test(sanitized.remediesAndPriorities[0].remedy));
  assert.ok(
    !/remoteness under\./i.test(sanitized.remediesAndPriorities[0].quantifiedLedgerApplication || '')
  );
});

test('enrichAndQuarantineWithAuslaw uses composite keys, strips placeholders, back-populates canonicalCitation, and round-robins 24 sections', async () => {
  const validateCalls: string[] = [];
  const extractCalls: Array<{ title: string; as_at?: string; allow_current_fallback?: boolean; sections: string[] }> = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/api/citations/validate')) {
      const q = new URL(url).searchParams.get('citation') || '';
      validateCalls.push(q);
      return new Response(JSON.stringify({ ok: true, valid: false }), { status: 200 });
    }
    if (url.includes('/api/citations/search')) {
      const q = new URL(url).searchParams.get('citation') || '';
      if (q.includes('Alpha v Beta')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                case_name: 'Alpha v Beta',
                neutralCitation: '[2004] HCA 12',
                article_id: 501,
                court: 'HCA',
                year: 2004,
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (q.includes('Gamma v Delta')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                case_name: 'Gamma v Delta',
                neutralCitation: '[2004] HCA 44',
                article_id: 502,
                court: 'HCA',
                year: 2004,
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }
    if (url.includes('/api/jade/case/')) {
      const id = url.includes('/501') ? '501' : '502';
      return new Response(
        JSON.stringify({
          ok: true,
          article_id: id,
          case_name: id === '501' ? 'Alpha v Beta' : 'Gamma v Delta',
          mnc: id === '501' ? '[2004] HCA 12' : '[2004] HCA 44',
          court: 'HCA',
          url: `https://jade.io/article/${id}`,
          paragraphs: ['This judgment establishes the relevant principle in Australian law.'],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/api/citations/citing-cases')) {
      return new Response(JSON.stringify({ ok: true, results: [] }), { status: 200 });
    }
    if (url.includes('/api/legislation/section')) {
      return new Response(JSON.stringify({ ok: true, found: false }), { status: 200 });
    }
    if (url.includes('/v1/extract-sections')) {
      const body = JSON.parse(String(init?.body || '{}'));
      extractCalls.push(body);
      return new Response(
        JSON.stringify({
          ok: true,
          sections: (body.sections || []).map((s: string) => ({ section: s, found: true, text: `Text of ${s}` })),
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ ok: false }), { status: 404 });
  };

  const client = new AuslawApiClient({ baseUrl: 'http://127.0.0.1:9025', timeoutMs: 5000 }, mockFetch);
  const payload = makeSampleDiscoveryPayload();
  payload.leadingAuthorities = [
    {
      caseName: 'Alpha v Beta',
      neutralCitation: 'Unverified in retrieved sources',
      courtLevel: 'HCA',
      bindingStatus: 'unknown',
      verifiedInSources: false,
      officialDomainVerified: false,
    },
    {
      caseName: 'Gamma v Delta',
      neutralCitation: '(2004)',
      courtLevel: 'HCA',
      bindingStatus: 'unknown',
      verifiedInSources: false,
      officialDomainVerified: false,
    },
  ];
  payload.precedentLineage = [];
  payload.equitableInterests = [];
  payload.equitableBarsAndDefences = [];
  payload.statutoryOverlays = [
    {
      act: 'A New Tax System (Goods and Services Tax) Act 1999 (Cth) (GST Act)',
      jurisdiction: 'cth',
      sections: Array.from({ length: 15 }, (_, i) => `s ${i + 1}`),
      effectOnNonStatutoryClaim: 'GST adjustment',
    },
    {
      act: 'Corporations Act 2001 (Cth)',
      jurisdiction: 'cth',
      sections: Array.from({ length: 15 }, (_, i) => `s ${100 + i}`),
      effectOnNonStatutoryClaim: 'Directors duties',
    },
  ];

  const enriched = await enrichAndQuarantineWithAuslaw({
    payload,
    targetJurisdiction: 'cth',
    resolvedCitations: [],
    sources: [],
    auslawClient: client,
    auslawReachable: true,
    requestedExplicitly: true,
  });

  // Never sends literal "Unverified in retrieved sources" to validateCitation
  assert.ok(!validateCalls.some((c) => /unverified in retrieved sources/i.test(c)));
  // Both authorities verified without colliding and canonicalCitation back-populated
  assert.equal(enriched.payload.leadingAuthorities.length, 2);
  assert.equal(enriched.payload.leadingAuthorities[0].neutralCitation, '[2004] HCA 12');
  assert.equal(enriched.payload.leadingAuthorities[1].neutralCitation, '[2004] HCA 44');
  // Round-robin 24 sections across both Acts, with mid-title paren preserved & trailing commentary stripped
  assert.equal(extractCalls.length, 24);
  assert.ok(extractCalls.every((c) => Boolean(c.as_at) && c.allow_current_fallback === true));
  const gstCalls = extractCalls.filter((c) => c.title === 'A New Tax System (Goods and Services Tax) Act 1999');
  const corpCalls = extractCalls.filter((c) => c.title === 'Corporations Act 2001');
  assert.equal(gstCalls.length, 12);
  assert.equal(corpCalls.length, 12);
});

test('doesCandidateMatchTargetAuthority supports all 9 AU jurisdiction reported series (Tas R, ACTLR, NTLR, ALJR) and allowReportedPageCorrection guards', () => {
  // 9-jurisdiction reported series alignment
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(2014) 24 Tas R 110', caseName: 'Tasmanian Timber Pty Ltd v State of Tasmania' },
      { reportedCitation: '(2014) 24 Tas R 110', caseName: 'Tasmanian Timber Pty Ltd v State of Tasmania', court: 'TASSC', year: 2014 }
    ),
    true
  );
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(2014) 24 Tas R 110', caseName: 'Tasmanian Timber Pty Ltd v State of Tasmania' },
      { reportedCitation: '(2014) 24 Tas R 110', caseName: 'Tasmanian Timber Pty Ltd v State of Tasmania', court: 'NSWCA', year: 2014 }
    ),
    false
  );
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(2016) 11 ACTLR 55', caseName: 'Canberra Builders Pty Ltd v Territory Planning Authority' },
      { reportedCitation: '(2016) 11 ACTLR 55', caseName: 'Canberra Builders Pty Ltd v Territory Planning Authority', court: 'ACTCA', year: 2016 }
    ),
    true
  );
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(2015) 35 NTLR 42', caseName: 'Darwin Marine Services v Northern Territory' },
      { reportedCitation: '(2015) 35 NTLR 42', caseName: 'Darwin Marine Services v Northern Territory', court: 'NTCA', year: 2015 }
    ),
    true
  );
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(1995) 69 ALJR 527', caseName: 'Northern Territory v Mengel' },
      { reportedCitation: '(1995) 69 ALJR 527', caseName: 'Northern Territory v Mengel', court: 'HCA', year: 1995 }
    ),
    true
  );

  // Strict default rejects wrong page
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(1995) 184 CLR 223', caseName: 'Northern Territory v Mengel' },
      { reportedCitation: '(1995) 184 CLR 102', caseName: 'Northern Territory v Mengel', court: 'HCA', year: 1995 }
    ),
    false
  );

  // allowReportedPageCorrection permits page difference when series+vol, year ±1, and both party sides match
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(1995) 184 CLR 223', caseName: 'Northern Territory v Mengel' },
      { reportedCitation: '(1995) 184 CLR 102', caseName: 'Northern Territory v Mengel', court: 'HCA', year: 1995 },
      { allowReportedPageCorrection: true }
    ),
    true
  );

  // Neutral-only candidate with matching court, year, and both party sides passes allowReportedPageCorrection
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(1995) 184 CLR 223', caseName: 'Northern Territory v Mengel' },
      { neutralCitation: '[1995] HCA 65', caseName: 'Northern Territory v Mengel' },
      { allowReportedPageCorrection: true }
    ),
    true
  );

  // Reject blank/bare title, mismatched party, mismatched year, missing year, mismatched volume, or mismatched court
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(1995) 184 CLR 223', caseName: 'Northern Territory v Mengel' },
      { reportedCitation: '(1995) 184 CLR 102', caseName: '', court: 'HCA', year: 1995 },
      { allowReportedPageCorrection: true }
    ),
    false
  );
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(1995) 184 CLR 223', caseName: 'Northern Territory v Mengel' },
      { reportedCitation: '(1995) 184 CLR 102', caseName: 'Northern Territory v Unrelated Corp', court: 'HCA', year: 1995 },
      { allowReportedPageCorrection: true }
    ),
    false
  );
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(1995) 184 CLR 223', caseName: 'Northern Territory v Mengel' },
      { reportedCitation: '(1995) 185 CLR 102', caseName: 'Northern Territory v Mengel', court: 'HCA', year: 1995 },
      { allowReportedPageCorrection: true }
    ),
    false
  );
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(1995) 184 CLR 223', caseName: 'Northern Territory v Mengel' },
      { reportedCitation: '(1998) 184 CLR 102', caseName: 'Northern Territory v Mengel', court: 'HCA', year: 1998 },
      { allowReportedPageCorrection: true }
    ),
    false
  );
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(1995) 184 CLR 223', caseName: 'Northern Territory v Mengel' },
      { caseName: 'Northern Territory v Mengel', court: 'HCA' },
      { allowReportedPageCorrection: true }
    ),
    false
  );
  assert.equal(
    doesCandidateMatchTargetAuthority(
      { citation: '(1995) 184 CLR 223', caseName: 'Northern Territory v Mengel' },
      { neutralCitation: '[1995] NSWCA 65', caseName: 'Northern Territory v Mengel' },
      { allowReportedPageCorrection: true }
    ),
    false
  );
});

test('enrichAndQuarantineWithAuslaw Step 4 recovers wrong-page reported citation (1995) 184 CLR 223 -> (1995) 184 CLR 102 and rewrites across all authority arrays', async () => {
  const mockFetch: typeof fetch = async (input) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    const url = new URL(urlStr);

    if (url.pathname === '/api/citations/validate') {
      const q = url.searchParams.get('citation') || '';
      if (q === 'Northern Territory v Mengel 1995') {
        return new Response(
          JSON.stringify({
            ok: true,
            valid: true,
            case_name: 'Northern Territory v Mengel',
            reported_citation: '(1995) 184 CLR 102',
            court: 'HCA',
            year: 1995,
            jade_article_id: '77102',
            canonical_url: 'https://jade.io/article/77102',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      // Steps 1 & 3 fail for the wrong-page citation and for mismatched-party/year cases
      return new Response(JSON.stringify({ ok: true, valid: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (url.pathname === '/api/citations/search') {
      const q = url.searchParams.get('citation') || '';
      if (q === 'Wrong Party v Someone 1995') {
        return new Response(
          JSON.stringify({
            results: [
              {
                case_name: 'Unrelated Alpha v Unrelated Beta',
                reported_citation: '(1995) 184 CLR 102',
                court: 'HCA',
                year: 1995,
                article_id: 77103,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (url.pathname === '/api/jade/case/77102') {
      return new Response(
        JSON.stringify({
          ok: true,
          article_id: '77102',
          case_name: 'Northern Territory v Mengel',
          reported_citation: '(1995) 184 CLR 102',
          court: 'HCA',
          year: 1995,
          url: 'https://jade.io/article/77102',
          catchwords: ['Tort', 'Misfeasance in public office', 'Unlawful act', 'Damages'],
          paragraphs: [
            'Misfeasance in public office requires an invalid or unauthorised act done maliciously or with knowledge of invalidity causing loss.',
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (url.pathname === '/api/citations/citing-cases') {
      return new Response(JSON.stringify({ ok: true, results: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ ok: false }), { status: 404 });
  };

  const client = new AuslawApiClient({ baseUrl: 'http://127.0.0.1:9025', timeoutMs: 5000 }, mockFetch);
  const payload = makeSampleDiscoveryPayload();
  payload.leadingAuthorities = [
    {
      caseName: 'Northern Territory v Mengel',
      neutralCitation: '(1995) 184 CLR 223',
      courtLevel: 'HCA',
      bindingStatus: 'unknown',
      verifiedInSources: false,
      officialDomainVerified: false,
    },
    {
      caseName: 'Wrong Party v Someone',
      neutralCitation: '(1995) 184 CLR 223',
      courtLevel: 'HCA',
      bindingStatus: 'unknown',
      verifiedInSources: false,
      officialDomainVerified: false,
    },
  ];
  payload.precedentLineage = [
    {
      authority: 'Northern Territory v Mengel',
      citation: '(1995) 184 CLR 223',
      court: 'HCA',
      year: '1995',
      role: 'high_court_reception',
      proposition: 'Misfeasance in public office requires knowledge or reckless indifference.',
    },
  ];
  payload.causesOfAction = [
    {
      id: 'COA-001',
      name: 'Misfeasance in Public Office',
      category: 'tort',
      jurisdiction: 'nt',
      elements: [
        {
          elementKey: 'ELM-001',
          label: 'Invalid or unauthorised act',
          legalTest: 'Public officer commits an invalid or unauthorised act causing loss.',
          burdenOfProof: 'plaintiff',
          standardOfProof: 'balance_of_probabilities',
          requiredFactualPredicate: 'Unlawful quarantine notice issued without authority.',
          verifiedAuthorities: [
            {
              caseName: 'Northern Territory v Mengel',
              citation: '(1995) 184 CLR 223',
              citatorVerified: false,
              judicialTreatment: 'unverified',
              bindingStatus: 'unknown',
            },
          ],
        },
      ],
    },
  ];
  payload.equitableInterests = [];
  payload.equitableBarsAndDefences = [];
  payload.statutoryOverlays = [];

  const enriched = await enrichAndQuarantineWithAuslaw({
    payload,
    targetJurisdiction: 'nt',
    resolvedCitations: [],
    sources: [],
    auslawClient: client,
    auslawReachable: true,
    requestedExplicitly: true,
  });

  // Recovered authority is rewritten to (1995) 184 CLR 102 across all 3 arrays; mismatched party is quarantined
  assert.equal(enriched.payload.leadingAuthorities.length, 1);
  assert.equal(enriched.payload.leadingAuthorities[0].neutralCitation, '(1995) 184 CLR 102');
  assert.equal(enriched.payload.leadingAuthorities[0].citatorVerified, true);
  assert.equal(enriched.payload.leadingAuthorities[0].bindingStatus, 'binding');

  assert.equal(enriched.payload.precedentLineage.length, 1);
  assert.equal(enriched.payload.precedentLineage[0].citation, '(1995) 184 CLR 102');

  const elemAuths = enriched.payload.causesOfAction[0].elements[0].verifiedAuthorities;
  assert.equal(elemAuths.length, 1);
  assert.equal(elemAuths[0].citation, '(1995) 184 CLR 102');

  // Wrong Party v Someone was NOT falsely recovered and was quarantined
  assert.ok(
    enriched.payload.quarantinedCitations.some((q) => q.caseName === 'Wrong Party v Someone')
  );
});

test('enrichAndQuarantineWithAuslaw never leaves judicialTreatment as unverified on citator-verified cases', async () => {
  const mockFetch = async (input: string | URL | Request): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(rawUrl);

    if (url.pathname === '/api/citations/search') {
      const cit = url.searchParams.get('citation') || '';
      if (/\[2007\] HCA 22/i.test(cit)) {
        return new Response(
          JSON.stringify({
            results: [
              {
                case_name: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
                neutral_citation: '[2007] HCA 22',
                court: 'HCA',
                year: 2007,
                article_id: 67123,
                url: 'https://jade.io/article/67123',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (/\[2010\] HCA 12/i.test(cit)) {
        return new Response(
          JSON.stringify({
            results: [
              {
                case_name: 'Miller & Associates Insurance Broking Pty Ltd v BMW Australia Finance Ltd',
                neutral_citation: '[2010] HCA 12',
                court: 'HCA',
                year: 2010,
                article_id: 149001,
                url: 'https://jade.io/article/149001',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (url.pathname === '/api/citations/citing-cases') {
      const caseName = url.searchParams.get('case_name') || '';
      if (/Farah/i.test(caseName)) {
        return new Response(
          JSON.stringify({
            ok: true,
            results: [
              {
                title: 'Subsequent Case [2015] NSWCA 10',
                citation: '[2015] NSWCA 10',
                court: 'NSWCA',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true, results: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ ok: false }), { status: 404 });
  };

  const client = new AuslawApiClient({ baseUrl: 'http://127.0.0.1:9025', timeoutMs: 5000 }, mockFetch);

  const payload = makeSampleDiscoveryPayload();
  payload.leadingAuthorities = [
    {
      caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
      neutralCitation: '[2007] HCA 22',
      courtLevel: 'HCA',
      bindingStatus: 'unknown',
      verifiedInSources: false,
      officialDomainVerified: false,
    },
    {
      caseName: 'Miller & Associates Insurance Broking Pty Ltd v BMW Australia Finance Ltd',
      neutralCitation: '[2010] HCA 12',
      courtLevel: 'HCA',
      bindingStatus: 'unknown',
      verifiedInSources: false,
      officialDomainVerified: false,
    },
  ];
  payload.precedentLineage = [];
  payload.equitableInterests = [];
  payload.equitableBarsAndDefences = [];

  const enriched = await enrichAndQuarantineWithAuslaw({
    payload,
    targetJurisdiction: 'nsw',
    resolvedCitations: [],
    sources: [],
    auslawClient: client,
    auslawReachable: true,
    requestedExplicitly: true,
  });

  assert.equal(enriched.payload.leadingAuthorities.length, 2);
  assert.equal(enriched.payload.leadingAuthorities[0].citatorVerified, true);
  assert.equal(enriched.payload.leadingAuthorities[0].judicialTreatment, 'followed');
  assert.equal(enriched.payload.leadingAuthorities[1].citatorVerified, true);
  assert.equal(enriched.payload.leadingAuthorities[1].judicialTreatment, 'followed');
});

test('quarantineAndEnrichDiscoveryPayload reconciles resolvedCitations against citatorMap and prunes unresolved dead entries', () => {
  const citatorMap = new Map<string, CitatorCheckEvidence>([
    [
      '[2007] hca 22',
      {
        citation: '[2007] HCA 22',
        caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
        citatorVerified: true,
        judicialTreatment: 'followed',
        verifiedUrl: 'https://jade.io/article/67123',
        jadeArticleId: '67123',
        court: 'HCA',
      },
    ],
  ]);

  const payload = makeSampleDiscoveryPayload();
  const res = quarantineAndEnrichDiscoveryPayload({
    payload,
    targetJurisdiction: 'nsw',
    resolvedCitations: [
      {
        kind: 'neutral_case',
        raw: '[2007] HCA 22',
        normalized: '[2007] HCA 22',
        resolved: false,
        isOfficialDomain: false,
        isGovAu: false,
        isJadeIo: false,
        matchScore: 0,
      },
      {
        kind: 'neutral_case',
        raw: '[2099] HCA 999',
        normalized: '[2099] HCA 999',
        resolved: false,
        isOfficialDomain: false,
        isGovAu: false,
        isJadeIo: false,
        matchScore: 0,
      },
    ],
    sources: [],
    citatorEvidenceMap: citatorMap,
  });

  const rc = res.payload.resolvedCitations || [];
  assert.equal(rc.length, 1);
  assert.equal(rc[0].normalized, '[2007] HCA 22');
  assert.equal(rc[0].resolved, true);
  assert.equal(rc[0].citatorVerified, true);
  assert.equal(rc[0].isOfficialDomain, true);
  assert.equal(rc[0].source?.uri, 'https://jade.io/article/67123');
});

test('selectSubstantiveParagraph deprioritizes procedural rules, special leave, notice of contention, and costs paragraphs', () => {
  const paragraphs = [
    {
      text: 'The respondent filed a notice of contention under Rule 42.08 of the High Court Rules seeking special leave and costs of the appeal regarding fiduciary duty.',
    },
    {
      text: 'A fiduciary must not obtain any unauthorised benefit from the relationship or place themselves in a position of conflict.',
    },
  ];
  const selected = selectSubstantiveParagraph(paragraphs, ['fiduciary', 'appeal']);
  assert.ok(selected?.includes('unauthorised benefit'));

  const noTermsSelected = selectSubstantiveParagraph(paragraphs, []);
  assert.ok(noTermsSelected?.includes('unauthorised benefit'));
});

test('quarantineAndEnrichDiscoveryPayload strips dangling parentheticals after scrubbing quarantined case names and deduplicates element authorities by jadeArticleId', () => {
  const citatorMap = new Map<string, CitatorCheckEvidence>([
    [
      '[2007] hca 22',
      {
        citation: '[2007] HCA 22',
        caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
        citatorVerified: true,
        judicialTreatment: 'followed',
        verifiedUrl: 'https://jade.io/article/67123',
        jadeArticleId: '67123',
        court: 'HCA',
      },
    ],
    [
      '(2007) 230 clr 89',
      {
        citation: '(2007) 230 CLR 89',
        caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
        citatorVerified: true,
        judicialTreatment: 'followed',
        verifiedUrl: 'https://jade.io/article/67123',
        jadeArticleId: '67123',
        court: 'HCA',
        pinpointExcerpt: 'Knowing receipt requires notice of a breach of fiduciary duty.',
      },
    ],
  ]);

  const payload = makeSampleDiscoveryPayload();
  payload.causesOfAction = [
    {
      id: 'COA-001',
      name: 'Accessorial Liability (Second Limb of Barnes v Addy)',
      category: 'common_law',
      jurisdiction: 'nsw',
      elements: [
        {
          elementKey: 'ELM-001',
          label: 'Knowing Receipt (Second Limb of Barnes v Addy)',
          legalTest: 'Receipt of trust property with knowledge of breach.',
          burdenOfProof: 'plaintiff',
          standardOfProof: 'balance_of_probabilities',
          requiredFactualPredicate: 'Property received with notice.',
          verifiedAuthorities: [
            {
              citation: '[2007] HCA 22',
              caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
              citatorVerified: false,
              judicialTreatment: 'followed',
              bindingStatus: 'persuasive',
            },
            {
              citation: '(2007) 230 CLR 89',
              caseName: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd',
              citatorVerified: false,
              judicialTreatment: 'followed',
              bindingStatus: 'persuasive',
            },
            {
              citation: '(1874) LR 9 Ch App 244',
              caseName: 'Barnes v Addy',
              citatorVerified: false,
              judicialTreatment: 'followed',
              bindingStatus: 'persuasive',
            },
          ],
        },
      ],
    },
  ];

  const res = quarantineAndEnrichDiscoveryPayload({
    payload,
    targetJurisdiction: 'nsw',
    resolvedCitations: [],
    sources: [],
    citatorEvidenceMap: citatorMap,
  });

  const coa = res.payload.causesOfAction[0];
  assert.equal(coa.elements[0].label, 'Knowing Receipt');
  assert.equal(coa.elements[0].verifiedAuthorities.length, 1);
  assert.equal(
    coa.elements[0].verifiedAuthorities[0].pinpointExcerpt,
    'Knowing receipt requires notice of a breach of fiduciary duty.'
  );
});
