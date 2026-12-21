import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inferJudicialTreatment,
  quarantineAndEnrichDiscoveryPayload,
  type CitatorCheckEvidence,
} from './citatorEnricher.ts';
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
