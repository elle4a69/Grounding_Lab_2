import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAustralianBindingStatus,
  detectCourtFromCitation,
  normalizeAustralianJurisdiction,
} from './courtHierarchy.ts';

test('normalizeAustralianJurisdiction maps codes and descriptive labels to canonical codes', () => {
  assert.equal(normalizeAustralianJurisdiction('Australia — Commonwealth'), 'cth');
  assert.equal(normalizeAustralianJurisdiction('NSW'), 'nsw');
  assert.equal(normalizeAustralianJurisdiction('New South Wales'), 'nsw');
  assert.equal(normalizeAustralianJurisdiction('Victoria'), 'vic');
  assert.equal(normalizeAustralianJurisdiction('qld'), 'qld');
  assert.equal(normalizeAustralianJurisdiction('Western Australia'), 'wa');
  assert.equal(normalizeAustralianJurisdiction('South Australia'), 'sa');
  assert.equal(normalizeAustralianJurisdiction('Tasmania'), 'tas');
  assert.equal(normalizeAustralianJurisdiction('Australian Capital Territory'), 'act');
  assert.equal(normalizeAustralianJurisdiction('Northern Territory'), 'nt');
  assert.equal(normalizeAustralianJurisdiction(undefined), 'cth');
});

test('computeAustralianBindingStatus enforces Australian court hierarchy including Farah Constructions & UK persuasive rule', () => {
  // HCA is binding in every Australian jurisdiction
  const hca = computeAustralianBindingStatus({
    citation: '[2007] HCA 22',
    targetJurisdiction: 'vic',
    judicialTreatment: 'followed',
  });
  assert.equal(hca.bindingStatus, 'binding');
  assert.equal(hca.hierarchyRank, 1);

  // Target jurisdiction intermediate appellate court is binding (rank 2)
  const targetAppellate = computeAustralianBindingStatus({
    citation: '[2020] NSWCA 120',
    targetJurisdiction: 'nsw',
    judicialTreatment: 'applied',
  });
  assert.equal(targetAppellate.bindingStatus, 'binding');
  assert.equal(targetAppellate.hierarchyRank, 2);

  // Interstate intermediate appellate court is binding under Farah Constructions (rank 3)
  const interstateAppellate = computeAustralianBindingStatus({
    citation: '[2020] VSCA 88',
    targetJurisdiction: 'nsw',
    judicialTreatment: 'followed',
  });
  assert.equal(interstateAppellate.bindingStatus, 'binding');
  assert.equal(interstateAppellate.hierarchyRank, 3);
  assert.match(interstateAppellate.rationale, /Farah Constructions/i);

  // Single judge of target jurisdiction is persuasive (comity)
  const singleJudge = computeAustralianBindingStatus({
    citation: '[2021] NSWSC 500',
    targetJurisdiction: 'nsw',
    judicialTreatment: 'followed',
  });
  assert.equal(singleJudge.bindingStatus, 'persuasive');
  assert.equal(singleJudge.hierarchyRank, 4);

  // UK & historical equity courts are strictly persuasive, never binding in Australia
  const uksc = computeAustralianBindingStatus({
    citation: '[2020] UKSC 15',
    targetJurisdiction: 'nsw',
    judicialTreatment: 'followed',
  });
  assert.equal(uksc.bindingStatus, 'persuasive');
  assert.equal(uksc.hierarchyRank, 7);

  const ukHist = computeAustralianBindingStatus({
    citation: '(1874) LR Ch App 244',
    targetJurisdiction: 'cth',
    judicialTreatment: 'followed',
  });
  assert.equal(ukHist.bindingStatus, 'persuasive');

  // Overruled treatment overrides hierarchy
  const overruled = computeAustralianBindingStatus({
    citation: '[1995] HCA 10',
    targetJurisdiction: 'cth',
    judicialTreatment: 'overruled',
  });
  assert.equal(overruled.bindingStatus, 'overruled');
});

test('detectCourtFromCitation and computeAustralianBindingStatus safely coerce non-string LLM values without throwing', () => {
  const nonStringValues: unknown[] = [
    ['High Court of Australia'],
    ['HCA', 'Apex'],
    42,
    { code: 'HCA' },
    null,
    undefined,
  ];

  for (const val of nonStringValues) {
    assert.doesNotThrow(() => {
      detectCourtFromCitation('[2007] HCA 22', val as unknown as string);
      detectCourtFromCitation(val as unknown as string, val as unknown as string);
      computeAustralianBindingStatus({
        citation: val as unknown as string,
        courtLevel: val as unknown as string,
        targetJurisdiction: val as unknown as string,
      });
    });
  }

  // Array courtLevelHint with recognizable court name still resolves deterministically
  const fromArrayHint = detectCourtFromCitation(undefined, ['High Court of Australia'] as unknown as string);
  assert.equal(fromArrayHint.courtCode, 'HCA');
  assert.equal(fromArrayHint.tier, 'apex_au');

  // Object/number/null/undefined hints without citation fall back cleanly to UNKNOWN
  const fromObjHint = detectCourtFromCitation(undefined, { level: 'HCA' } as unknown as string);
  assert.equal(fromObjHint.courtCode, 'UNKNOWN');
  const fromNumHint = detectCourtFromCitation(undefined, 123 as unknown as string);
  assert.equal(fromNumHint.courtCode, 'UNKNOWN');
});
