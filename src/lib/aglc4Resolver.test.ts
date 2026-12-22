import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isOfficialLegalDomain,
  parseAglc4Citations,
  resolveAglc4Citations,
} from './aglc4Resolver.ts';

test('parseAglc4Citations parses historical UK/equity, pre-1800, and Australian specialist report series', () => {
  const sample = [
    'Keech v Sandford (1726) 25 ER 223;',
    'Barnes v Addy (1874) LR Ch App 244;',
    'Twyne’s Case (1601) 76 ER 809;',
    'Erlanger v New Sombrero Phosphate Co (1878) 3 App Cas 1218;',
    'Farah Constructions Pty Ltd v Say-Dee Pty Ltd [2007] HCA 22, [135];',
    'Muschinski v Dodds (1985) 160 CLR 583;',
    'Hospital Products Ltd v United States Surgical Corporation (1984) 156 CLR 41;',
    'Breen v Williams (1996) 186 CLR 71;',
    'Test v Party (1990) 20 NSWLR 101;',
    'Legacy v Legacy (1955) 55 SR (NSW) 210;',
    'VicCase v Other [1998] 2 VR 45;',
    'OldVic v Other (1899) 25 VLR 312;',
    'QldCase v Other [2002] 1 Qd R 120;',
    'CorpCase v Other (2005) 54 ACSR 200;',
    'PropCase v Other (2011) 16 BPR 30455;',
    'TortCase v Other (1999) Aust Torts Reports 81500;',
    'Civil Liability Act 2002 (NSW) s 5B;',
    'Limitation Act 1969 (NSW) s 14(1)(a).',
  ].join(' ');

  const parsed = parseAglc4Citations(sample);
  const normalizedSet = new Set(parsed.map((p) => p.normalized));

  assert.ok(normalizedSet.has('(1726) 25 ER 223'), 'parses pre-1800 English Reports');
  assert.ok(normalizedSet.has('(1601) 76 ER 809'), 'parses 1601 English Reports');
  assert.ok(normalizedSet.has('(1874) LR Ch App 244'), 'parses LR Ch App');
  assert.ok(normalizedSet.has('(1878) 3 App Cas 1218'), 'parses App Cas');
  assert.ok(normalizedSet.has('[2007] HCA 22'), 'parses HCA neutral citation');
  assert.ok(normalizedSet.has('(1985) 160 CLR 583'), 'parses CLR');
  assert.ok(normalizedSet.has('(1990) 20 NSWLR 101'), 'parses NSWLR');
  assert.ok(normalizedSet.has('(1955) 55 SR (NSW) 210'), 'parses SR (NSW)');
  assert.ok(normalizedSet.has('[1998] 2 VR 45'), 'parses VR');
  assert.ok(normalizedSet.has('(1899) 25 VLR 312'), 'parses VLR');
  assert.ok(normalizedSet.has('[2002] 1 Qd R 120'), 'parses Qd R');
  assert.ok(normalizedSet.has('(2005) 54 ACSR 200'), 'parses ACSR');
  assert.ok(normalizedSet.has('(2011) 16 BPR 30455'), 'parses BPR');
  assert.ok(normalizedSet.has('(1999) Aust Torts Reports 81500'), 'parses Aust Torts Reports');
  assert.ok(normalizedSet.has('Civil Liability Act 2002 (NSW) s 5B'), 'parses NSW legislation');
  assert.ok(normalizedSet.has('Limitation Act 1969 (NSW) s 14(1)(a)'), 'parses Limitation Act');
});

test('isOfficialLegalDomain recognizes Australian, UK, and NZ official portals', () => {
  assert.equal(isOfficialLegalDomain('hcourt.gov.au'), true);
  assert.equal(isOfficialLegalDomain('jade.io'), true);
  assert.equal(isOfficialLegalDomain('www.bailii.org'), true);
  assert.equal(isOfficialLegalDomain('supremecourt.uk'), true);
  assert.equal(isOfficialLegalDomain('caselaw.nationalarchives.gov.uk'), true);
  assert.equal(isOfficialLegalDomain('www.nzlii.org'), true);
  assert.equal(isOfficialLegalDomain('wikipedia.org'), false);
  assert.equal(isOfficialLegalDomain('reddit.com'), false);
});

test('resolveAglc4Citations resolves UK/historical citations against official bailii.org source', () => {
  const resolved = resolveAglc4Citations(
    ['See Barnes v Addy (1874) LR Ch App 244 and Farah Constructions Pty Ltd v Say-Dee Pty Ltd [2007] HCA 22.'],
    [
      {
        index: 0,
        title: 'Barnes v Addy (1874) LR Ch App 244',
        domain: 'bailii.org',
        uri: 'https://www.bailii.org/uk/cases/UKLawRpCh/1874/244.html',
      },
      {
        index: 1,
        title: 'Farah Constructions Pty Ltd v Say-Dee Pty Ltd [2007] HCA 22',
        domain: 'hcourt.gov.au',
        uri: 'https://eresources.hcourt.gov.au/showCase/2007/HCA/22',
      },
    ]
  );

  const barnes = resolved.find((r) => r.normalized === '(1874) LR Ch App 244');
  const farah = resolved.find((r) => r.normalized === '[2007] HCA 22');
  assert.ok(barnes?.resolved && barnes.isOfficialDomain);
  assert.ok(farah?.resolved && farah.isOfficialDomain && farah.isGovAu);
});

test('parseAglc4Citations executes in strictly linear time without ReDoS on adversarial input', () => {
  const adversarial = `${'Alpha Beta Gamma Delta '.repeat(4000)} Act 2020 ${'A '.repeat(4000)}`;
  const started = Date.now();
  const parsed = parseAglc4Citations(adversarial);
  const elapsedMs = Date.now() - started;
  assert.ok(Array.isArray(parsed));
  assert.ok(elapsedMs < 250, `Expected linear-time parsing (<250ms), got ${elapsedMs}ms`);
});

test('parseAglc4Citations parses compound Schedule + section pinpoints and Australian Consumer Law short-form pinpoints', () => {
  const sample = [
    'Competition and Consumer Act 2010 (Cth) Schedule 2, s 18;',
    'Competition and Consumer Act 2010 (Cth) Sch 2 ss 4, 18;',
    'Australian Consumer Law s 18;',
    'Australian Consumer Law ss 236-237.',
  ].join(' ');

  const parsed = parseAglc4Citations(sample);
  const normalizedSet = new Set(parsed.map((p) => p.normalized));

  assert.ok(
    normalizedSet.has('Competition and Consumer Act 2010 (Cth) Schedule 2, s 18'),
    'parses CCA 2010 Schedule 2, s 18'
  );
  assert.ok(
    normalizedSet.has('Competition and Consumer Act 2010 (Cth) Sch 2 ss 4, 18'),
    'parses CCA 2010 Sch 2 ss 4, 18'
  );
  assert.ok(normalizedSet.has('Australian Consumer Law s 18'), 'parses Australian Consumer Law s 18');
  assert.ok(
    normalizedSet.has('Australian Consumer Law ss 236-237'),
    'parses Australian Consumer Law ss 236-237'
  );
});

test('parseAglc4Citations handles 8000-word adversarial legislation pinpoint input under 250ms', () => {
  const eightThousandWords = `${'Competition and Consumer Act 2010 (Cth) Schedule 2, s 18, '.repeat(800)} ${'word '.repeat(2400)}`;
  const started = Date.now();
  const parsed = parseAglc4Citations(eightThousandWords);
  const elapsedMs = Date.now() - started;
  assert.ok(parsed.length > 0);
  assert.ok(elapsedMs < 250, `Expected <250ms on 8000-word input, got ${elapsedMs}ms`);
});

test('parseAglc4Citations parses parenthetical Act titles and minor connectors in linear time', () => {
  const sample = [
    'A New Tax System (Goods and Services Tax) Act 1999 (Cth) s 9-5;',
    'Personal Property Securities (Consequential Amendments) Act 2009 (Cth) s 10.',
  ].join(' ');
  const parsed = parseAglc4Citations(sample);
  const normalizedSet = new Set(parsed.map((p) => p.normalized));
  assert.ok(
    normalizedSet.has('A New Tax System (Goods and Services Tax) Act 1999 (Cth) s 9-5'),
    'parses A New Tax System (Goods and Services Tax) Act 1999 (Cth) s 9-5'
  );
  assert.ok(
    normalizedSet.has('Personal Property Securities (Consequential Amendments) Act 2009 (Cth) s 10'),
    'parses Personal Property Securities (Consequential Amendments) Act 2009 (Cth) s 10'
  );
});

test('resolveAglc4Citations rejects conflicting neutral citations and refuses jade.io + party-name resolution without tuple match', () => {
  const resolvedConflicting = resolveAglc4Citations(
    ['See Selig v Wealthsure Pty Ltd [2013] FCA 348.'],
    [
      {
        index: 0,
        title: 'Selig v Wealthsure Pty Ltd [2015] HCA 18',
        domain: 'jade.io',
        uri: 'https://jade.io/article/391000',
      },
    ]
  );
  const fcaCit = resolvedConflicting.find((r) => r.normalized === '[2013] FCA 348');
  assert.ok(fcaCit);
  assert.equal(fcaCit.resolved, false, 'must reject [2015] HCA 18 source for [2013] FCA 348');
  assert.equal(fcaCit.matchScore, 0);

  const resolvedNoTuple = resolveAglc4Citations(
    ['See Selig v Wealthsure Pty Ltd [2013] FCA 348.'],
    [
      {
        index: 0,
        title: 'Selig v Wealthsure Pty Ltd',
        domain: 'jade.io',
        uri: 'https://jade.io/article/391000',
      },
    ]
  );
  const noTupleCit = resolvedNoTuple.find((r) => r.normalized === '[2013] FCA 348');
  assert.ok(noTupleCit);
  assert.equal(
    noTupleCit.resolved,
    false,
    'must not resolve neutral_case from jade.io + party name alone without (year, court, number) match'
  );
});

test('resolveAglc4Citations rejects conflicting legislation Schedule/Part/Section pinpoints while preserving Act-level .gov.au landing pages', () => {
  const conflicting = resolveAglc4Citations(
    ['Competition and Consumer Act 2010 (Cth) Part VIA.'],
    [
      {
        index: 0,
        title: 'Competition and Consumer Act 2010 (Cth) - Schedule 2 s 18',
        domain: 'legislation.gov.au',
        uri: 'https://www.legislation.gov.au/C2004A00109/latest/text/sch2/s18',
      },
    ]
  );
  const partVia = conflicting.find(
    (r) => r.normalized === 'Competition and Consumer Act 2010 (Cth) Part VIA'
  );
  assert.ok(partVia);
  assert.equal(partVia.resolved, false, 'Part VIA must not resolve against Schedule 2 s 18');
  assert.equal(partVia.matchScore, 0);

  const conflictingSec = resolveAglc4Citations(
    ['Competition and Consumer Act 2010 (Cth) Schedule 2, s 29.'],
    [
      {
        index: 0,
        title: 'Competition and Consumer Act 2010 (Cth) - Schedule 2 s 18',
        domain: 'legislation.gov.au',
        uri: 'https://www.legislation.gov.au/C2004A00109/latest/text/sch2/s18',
      },
    ]
  );
  const sch2S29 = conflictingSec.find(
    (r) => r.normalized === 'Competition and Consumer Act 2010 (Cth) Schedule 2, s 29'
  );
  assert.ok(sch2S29);
  assert.equal(sch2S29.resolved, false, 'Schedule 2 s 29 must not resolve against Schedule 2 s 18');
  assert.equal(sch2S29.matchScore, 0);

  const actLanding = resolveAglc4Citations(
    [
      'Competition and Consumer Act 2010 (Cth) Part VIA; Competition and Consumer Act 2010 (Cth) Schedule 2, s 18.',
    ],
    [
      {
        index: 0,
        title: 'Competition and Consumer Act 2010 - Federal Register of Legislation',
        domain: 'legislation.gov.au',
        uri: 'https://www.legislation.gov.au/C2004A00109/latest/text',
      },
    ]
  );
  const partViaLanding = actLanding.find(
    (r) => r.normalized === 'Competition and Consumer Act 2010 (Cth) Part VIA'
  );
  const sch2Landing = actLanding.find(
    (r) => r.normalized === 'Competition and Consumer Act 2010 (Cth) Schedule 2, s 18'
  );
  assert.ok(partViaLanding?.resolved && partViaLanding.isGovAu, 'Act-level .gov.au landing page preserved for Part VIA');
  assert.ok(sch2Landing?.resolved && sch2Landing.isGovAu, 'Act-level .gov.au landing page preserved for Schedule 2, s 18');
});

test('parseAglc4Citations strips leading prose prepositions and structural container prefixes iteratively', () => {
  const sample = [
    'Under Part VIA of the Competition and Consumer Act 2010 (Cth), proportionate liability applies.',
    'Pursuant to Schedule 2 of the Competition and Consumer Act 2010 (Cth) s 18, misleading conduct is prohibited.',
    'Section 140 of the Evidence Act 1995 (NSW) governs the civil standard of proof.',
    'In Division 2 of the Corporations Act 2001 (Cth), directors owe statutory duties.',
    'See the Civil Liability Act 2002 (NSW) s 5B.',
  ].join(' ');

  const parsed = parseAglc4Citations(sample).filter((c) => c.kind === 'legislation');
  assert.equal(parsed.length, 5);
  assert.equal(parsed[0].statuteTitle, 'Competition and Consumer Act 2010');
  assert.equal(parsed[0].normalized, 'Competition and Consumer Act 2010 (Cth)');
  assert.equal(parsed[1].statuteTitle, 'Competition and Consumer Act 2010');
  assert.equal(parsed[1].normalized, 'Competition and Consumer Act 2010 (Cth) s 18');
  assert.equal(parsed[2].statuteTitle, 'Evidence Act 1995');
  assert.equal(parsed[2].normalized, 'Evidence Act 1995 (NSW)');
  assert.equal(parsed[3].statuteTitle, 'Corporations Act 2001');
  assert.equal(parsed[3].normalized, 'Corporations Act 2001 (Cth)');
  assert.equal(parsed[4].statuteTitle, 'Civil Liability Act 2002');
  assert.equal(parsed[4].normalized, 'Civil Liability Act 2002 (NSW) s 5B');
});

test('parseAglc4Citations strips unbalanced trailing parens from parenthesized legislation pinpoints while preserving balanced subsections', () => {
  const sample = [
    'Interest is claimed (Federal Court of Australia Act 1976 (Cth) s 51A).',
    'Liability arises (Competition and Consumer Act 2010 (Cth) s 18(1)).',
    'Limitation Act 1969 (NSW) s 14(1)(a) applies.',
  ].join(' ');

  const parsed = parseAglc4Citations(sample).filter((c) => c.kind === 'legislation');
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].pinpoint, 's 51A');
  assert.equal(parsed[0].normalized, 'Federal Court of Australia Act 1976 (Cth) s 51A');
  assert.equal(parsed[1].pinpoint, 's 18(1)');
  assert.equal(parsed[1].normalized, 'Competition and Consumer Act 2010 (Cth) s 18(1)');
  assert.equal(parsed[2].pinpoint, 's 14(1)(a)');
  assert.equal(parsed[2].normalized, 'Limitation Act 1969 (NSW) s 14(1)(a)');
});

test('resolveAglc4Citations rejects reported_case sources whose neutral citation year conflicts by more than 2 years', () => {
  const resolved = resolveAglc4Citations(
    ['See Commercial Bank of Australia Ltd v Amadio (1983) 151 CLR 447.'],
    [
      {
        index: 0,
        title: 'Modern Citing Case [2026] FCA 123 (discussing Amadio (1983) 151 CLR 447)',
        domain: 'jade.io',
        uri: 'https://jade.io/article/999999',
      },
    ]
  );

  const amadio = resolved.find((r) => r.normalized === '(1983) 151 CLR 447');
  assert.ok(amadio);
  assert.equal(amadio.resolved, false, '2026 neutral citation must not hijack 1983 reported citation');
  assert.equal(amadio.matchScore, 0);

  const matchingYear = resolveAglc4Citations(
    ['See Commercial Bank of Australia Ltd v Amadio (1983) 151 CLR 447.'],
    [
      {
        index: 0,
        title: 'Commercial Bank of Australia Ltd v Amadio (1983) 151 CLR 447',
        domain: 'hcourt.gov.au',
        uri: 'https://eresources.hcourt.gov.au/showCase/1983/HCA/14',
      },
    ]
  );
  const amadioValid = matchingYear.find((r) => r.normalized === '(1983) 151 CLR 447');
  assert.ok(amadioValid?.resolved && amadioValid.isGovAu, 'matching 1983 neutral URL resolves cleanly');
});

test('resolveAglc4Citations rejects reported_case sources with conflicting case party names in the same year', () => {
  const resolved = resolveAglc4Citations(
    ['See Alpha Holdings Pty Ltd v Beta Corp (1995) 182 CLR 100.'],
    [
      {
        index: 0,
        title: 'Gamma Investments Pty Ltd v Delta Ltd (1995) 182 CLR 100',
        domain: 'hcourt.gov.au',
        uri: 'https://eresources.hcourt.gov.au/showCase/1995/HCA/1',
      },
    ]
  );

  const alpha = resolved.find((r) => r.normalized === '(1995) 182 CLR 100');
  assert.ok(alpha);
  assert.equal(alpha.resolved, false, 'same-year case with conflicting party names must not resolve');
  assert.equal(alpha.matchScore, 0);

  const matchingParties = resolveAglc4Citations(
    ['See Alpha Holdings Pty Ltd v Beta Corp (1995) 182 CLR 100.'],
    [
      {
        index: 0,
        title: 'Alpha Holdings Pty Ltd v Beta Corp (1995) 182 CLR 100',
        domain: 'hcourt.gov.au',
        uri: 'https://eresources.hcourt.gov.au/showCase/1995/HCA/2',
      },
    ]
  );
  const alphaValid = matchingParties.find((r) => r.normalized === '(1995) 182 CLR 100');
  assert.ok(alphaValid?.resolved && alphaValid.isGovAu, 'matching party names resolve cleanly');
});
