import type {
  AustralianJurisdictionCode,
  AuthorityBindingStatus,
  JudicialTreatment,
} from '../types/search.ts';

export const AUSTRALIAN_JURISDICTION_CODES: readonly AustralianJurisdictionCode[] = [
  'cth',
  'nsw',
  'vic',
  'qld',
  'wa',
  'sa',
  'tas',
  'act',
  'nt',
] as const;

export const JURISDICTION_LABELS: Record<AustralianJurisdictionCode, string> = {
  cth: 'Australia — Commonwealth',
  nsw: 'New South Wales',
  vic: 'Victoria',
  qld: 'Queensland',
  wa: 'Western Australia',
  sa: 'South Australia',
  tas: 'Tasmania',
  act: 'Australian Capital Territory',
  nt: 'Northern Territory',
};

export const STATUTE_JURISDICTION_LABELS: Record<AustralianJurisdictionCode, string> = {
  cth: 'Cth',
  nsw: 'NSW',
  vic: 'Vic',
  qld: 'Qld',
  wa: 'WA',
  sa: 'SA',
  tas: 'Tas',
  act: 'ACT',
  nt: 'NT',
};

export function formatStatuteJurisdictionLabel(jurisdiction?: string): string {
  const code = normalizeAustralianJurisdiction(jurisdiction);
  return STATUTE_JURISDICTION_LABELS[code] || code.toUpperCase();
}

/**
 * Safely coerces an arbitrary (possibly LLM-extracted) value to a trimmed string
 * without throwing TypeError on arrays, numbers, objects, null, or undefined.
 */
export function coerceTrimmedString(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) {
    return value
      .map((item) =>
        typeof item === 'string'
          ? item
          : item != null && typeof item !== 'object'
            ? String(item)
            : ''
      )
      .filter(Boolean)
      .join(' ')
      .trim();
  }
  if (value != null && typeof value !== 'object') {
    return String(value).trim();
  }
  return '';
}

/**
 * Normalizes any descriptive or shorthand jurisdiction input to a canonical
 * AustralianJurisdictionCode (defaulting to 'cth' for national / Commonwealth queries).
 */
export function normalizeAustralianJurisdiction(input?: string): AustralianJurisdictionCode {
  const raw = coerceTrimmedString(input);
  if (!raw) return 'cth';
  const norm = raw.toLowerCase();

  if (norm === 'cth' || norm === 'commonwealth' || norm === 'federal' || norm === 'aus' || norm === 'australia') {
    return 'cth';
  }
  if (norm === 'nsw' || norm.includes('new south wales') || /\bnsw\b/.test(norm)) return 'nsw';
  if (norm === 'vic' || norm.includes('victoria') || /\bvic\b/.test(norm)) return 'vic';
  if (norm === 'qld' || norm.includes('queensland') || /\bqld\b/.test(norm)) return 'qld';
  if (norm === 'wa' || norm.includes('western australia') || /\bwa\b/.test(norm)) return 'wa';
  if (norm === 'sa' || norm.includes('south australia') || /\bsa\b/.test(norm)) return 'sa';
  if (norm === 'tas' || norm.includes('tasmania') || /\btas\b/.test(norm)) return 'tas';
  if (norm === 'act' || norm.includes('australian capital territory') || /\bact\b/.test(norm)) return 'act';
  if (norm === 'nt' || norm.includes('northern territory') || /\bnt\b/.test(norm)) return 'nt';

  return 'cth';
}

export interface DetectedCourtInfo {
  courtCode: string;
  normalizedCourtLevel: string;
  jurisdiction: AustralianJurisdictionCode | 'uk' | 'nz' | 'overseas' | 'unknown';
  tier:
    | 'apex_au'
    | 'intermediate_appellate_au'
    | 'superior_trial_au'
    | 'lower_or_tribunal_au'
    | 'overseas_persuasive'
    | 'unknown';
}

const COURT_PROFILES: Record<string, Omit<DetectedCourtInfo, 'courtCode'>> = {
  // Australian Apex
  HCA: { normalizedCourtLevel: 'High Court of Australia', jurisdiction: 'cth', tier: 'apex_au' },
  CLR: { normalizedCourtLevel: 'High Court of Australia', jurisdiction: 'cth', tier: 'apex_au' },
  ALJR: { normalizedCourtLevel: 'High Court of Australia', jurisdiction: 'cth', tier: 'apex_au' },

  // Australian Intermediate Appellate Courts
  FCAFC: { normalizedCourtLevel: 'Full Court of the Federal Court of Australia', jurisdiction: 'cth', tier: 'intermediate_appellate_au' },
  FamCAFC: { normalizedCourtLevel: 'Full Court of the Family Court of Australia', jurisdiction: 'cth', tier: 'intermediate_appellate_au' },
  FedCFamC1A: { normalizedCourtLevel: 'Federal Circuit and Family Court (Appellate)', jurisdiction: 'cth', tier: 'intermediate_appellate_au' },
  NSWCA: { normalizedCourtLevel: 'NSW Court of Appeal', jurisdiction: 'nsw', tier: 'intermediate_appellate_au' },
  NSWCCA: { normalizedCourtLevel: 'NSW Court of Criminal Appeal', jurisdiction: 'nsw', tier: 'intermediate_appellate_au' },
  VSCA: { normalizedCourtLevel: 'Victorian Court of Appeal', jurisdiction: 'vic', tier: 'intermediate_appellate_au' },
  QCA: { normalizedCourtLevel: 'Queensland Court of Appeal', jurisdiction: 'qld', tier: 'intermediate_appellate_au' },
  WASCA: { normalizedCourtLevel: 'Western Australian Court of Appeal', jurisdiction: 'wa', tier: 'intermediate_appellate_au' },
  SASCA: { normalizedCourtLevel: 'South Australian Court of Appeal', jurisdiction: 'sa', tier: 'intermediate_appellate_au' },
  SASCFC: { normalizedCourtLevel: 'Full Court of the Supreme Court of South Australia', jurisdiction: 'sa', tier: 'intermediate_appellate_au' },
  TASFC: { normalizedCourtLevel: 'Full Court of the Supreme Court of Tasmania', jurisdiction: 'tas', tier: 'intermediate_appellate_au' },
  TASCCA: { normalizedCourtLevel: 'Tasmanian Court of Criminal Appeal', jurisdiction: 'tas', tier: 'intermediate_appellate_au' },
  ACTCA: { normalizedCourtLevel: 'ACT Court of Appeal', jurisdiction: 'act', tier: 'intermediate_appellate_au' },
  NTCA: { normalizedCourtLevel: 'NT Court of Appeal', jurisdiction: 'nt', tier: 'intermediate_appellate_au' },
  NTCCA: { normalizedCourtLevel: 'NT Court of Criminal Appeal', jurisdiction: 'nt', tier: 'intermediate_appellate_au' },

  // Australian Superior Trial Courts & State Report Series
  FCA: { normalizedCourtLevel: 'Federal Court of Australia (Single Judge)', jurisdiction: 'cth', tier: 'superior_trial_au' },
  FCR: { normalizedCourtLevel: 'Federal Court of Australia', jurisdiction: 'cth', tier: 'superior_trial_au' },
  NSWSC: { normalizedCourtLevel: 'Supreme Court of New South Wales', jurisdiction: 'nsw', tier: 'superior_trial_au' },
  NSWLR: { normalizedCourtLevel: 'Supreme Court of New South Wales (NSWLR)', jurisdiction: 'nsw', tier: 'superior_trial_au' },
  'SR (NSW)': { normalizedCourtLevel: 'Supreme Court of New South Wales (SR NSW)', jurisdiction: 'nsw', tier: 'superior_trial_au' },
  NSWLEC: { normalizedCourtLevel: 'Land and Environment Court of NSW', jurisdiction: 'nsw', tier: 'superior_trial_au' },
  VSC: { normalizedCourtLevel: 'Supreme Court of Victoria', jurisdiction: 'vic', tier: 'superior_trial_au' },
  VR: { normalizedCourtLevel: 'Supreme Court of Victoria (VR)', jurisdiction: 'vic', tier: 'superior_trial_au' },
  VLR: { normalizedCourtLevel: 'Supreme Court of Victoria (VLR)', jurisdiction: 'vic', tier: 'superior_trial_au' },
  QSC: { normalizedCourtLevel: 'Supreme Court of Queensland', jurisdiction: 'qld', tier: 'superior_trial_au' },
  'Qd R': { normalizedCourtLevel: 'Supreme Court of Queensland (Qd R)', jurisdiction: 'qld', tier: 'superior_trial_au' },
  WASC: { normalizedCourtLevel: 'Supreme Court of Western Australia', jurisdiction: 'wa', tier: 'superior_trial_au' },
  WAR: { normalizedCourtLevel: 'Supreme Court of Western Australia (WAR)', jurisdiction: 'wa', tier: 'superior_trial_au' },
  SASC: { normalizedCourtLevel: 'Supreme Court of South Australia', jurisdiction: 'sa', tier: 'superior_trial_au' },
  SASR: { normalizedCourtLevel: 'Supreme Court of South Australia (SASR)', jurisdiction: 'sa', tier: 'superior_trial_au' },
  TASSC: { normalizedCourtLevel: 'Supreme Court of Tasmania', jurisdiction: 'tas', tier: 'superior_trial_au' },
  'Tas R': { normalizedCourtLevel: 'Supreme Court of Tasmania (Tas R)', jurisdiction: 'tas', tier: 'superior_trial_au' },
  ACTSC: { normalizedCourtLevel: 'Supreme Court of the ACT', jurisdiction: 'act', tier: 'superior_trial_au' },
  NTSC: { normalizedCourtLevel: 'Supreme Court of the Northern Territory', jurisdiction: 'nt', tier: 'superior_trial_au' },

  // Australian Lower Courts & Tribunals
  FCCA: { normalizedCourtLevel: 'Federal Circuit Court of Australia', jurisdiction: 'cth', tier: 'lower_or_tribunal_au' },
  FedCFamC1F: { normalizedCourtLevel: 'Federal Circuit and Family Court (Div 1)', jurisdiction: 'cth', tier: 'lower_or_tribunal_au' },
  FedCFamC2G: { normalizedCourtLevel: 'Federal Circuit and Family Court (Div 2)', jurisdiction: 'cth', tier: 'lower_or_tribunal_au' },
  AATA: { normalizedCourtLevel: 'Administrative Appeals Tribunal', jurisdiction: 'cth', tier: 'lower_or_tribunal_au' },
  ARTA: { normalizedCourtLevel: 'Administrative Review Tribunal', jurisdiction: 'cth', tier: 'lower_or_tribunal_au' },
  FWCFB: { normalizedCourtLevel: 'Fair Work Commission Full Bench', jurisdiction: 'cth', tier: 'lower_or_tribunal_au' },
  FWC: { normalizedCourtLevel: 'Fair Work Commission', jurisdiction: 'cth', tier: 'lower_or_tribunal_au' },
  NSWDC: { normalizedCourtLevel: 'District Court of NSW', jurisdiction: 'nsw', tier: 'lower_or_tribunal_au' },
  NSWCATAP: { normalizedCourtLevel: 'NSW Civil and Administrative Tribunal Appeal Panel', jurisdiction: 'nsw', tier: 'lower_or_tribunal_au' },
  VCC: { normalizedCourtLevel: 'County Court of Victoria', jurisdiction: 'vic', tier: 'lower_or_tribunal_au' },
  VCAT: { normalizedCourtLevel: 'Victorian Civil and Administrative Tribunal', jurisdiction: 'vic', tier: 'lower_or_tribunal_au' },
  QDC: { normalizedCourtLevel: 'District Court of Queensland', jurisdiction: 'qld', tier: 'lower_or_tribunal_au' },
  QCAT: { normalizedCourtLevel: 'Queensland Civil and Administrative Tribunal', jurisdiction: 'qld', tier: 'lower_or_tribunal_au' },
  WADC: { normalizedCourtLevel: 'District Court of Western Australia', jurisdiction: 'wa', tier: 'lower_or_tribunal_au' },
  SADC: { normalizedCourtLevel: 'District Court of South Australia', jurisdiction: 'sa', tier: 'lower_or_tribunal_au' },

  // UK & Privy Council (Persuasive in Australia post-Australia Act 1986)
  UKSC: { normalizedCourtLevel: 'Supreme Court of the United Kingdom', jurisdiction: 'uk', tier: 'overseas_persuasive' },
  UKHL: { normalizedCourtLevel: 'House of Lords (UK)', jurisdiction: 'uk', tier: 'overseas_persuasive' },
  UKPC: { normalizedCourtLevel: 'Judicial Committee of the Privy Council', jurisdiction: 'uk', tier: 'overseas_persuasive' },
  EWCA: { normalizedCourtLevel: 'Court of Appeal of England and Wales', jurisdiction: 'uk', tier: 'overseas_persuasive' },
  EWHC: { normalizedCourtLevel: 'High Court of England and Wales', jurisdiction: 'uk', tier: 'overseas_persuasive' },
  ER: { normalizedCourtLevel: 'English Reports (Historical UK)', jurisdiction: 'uk', tier: 'overseas_persuasive' },
  'LR Ch App': { normalizedCourtLevel: 'Court of Appeal in Chancery (UK)', jurisdiction: 'uk', tier: 'overseas_persuasive' },
  'LR Eq': { normalizedCourtLevel: 'Court of Chancery Equity Cases (UK)', jurisdiction: 'uk', tier: 'overseas_persuasive' },
  'LR HL': { normalizedCourtLevel: 'House of Lords (UK)', jurisdiction: 'uk', tier: 'overseas_persuasive' },
  'App Cas': { normalizedCourtLevel: 'House of Lords / Privy Council (UK)', jurisdiction: 'uk', tier: 'overseas_persuasive' },
  AC: { normalizedCourtLevel: 'Appeal Cases (UK)', jurisdiction: 'uk', tier: 'overseas_persuasive' },
  Ch: { normalizedCourtLevel: 'Chancery Division / Court of Appeal (UK)', jurisdiction: 'uk', tier: 'overseas_persuasive' },
  'Ch D': { normalizedCourtLevel: 'Chancery Division (UK)', jurisdiction: 'uk', tier: 'overseas_persuasive' },
  KB: { normalizedCourtLevel: "King's Bench (UK)", jurisdiction: 'uk', tier: 'overseas_persuasive' },
  QB: { normalizedCourtLevel: "Queen's Bench (UK)", jurisdiction: 'uk', tier: 'overseas_persuasive' },
  WLR: { normalizedCourtLevel: 'Weekly Law Reports (UK)', jurisdiction: 'uk', tier: 'overseas_persuasive' },
  'All ER': { normalizedCourtLevel: 'All England Law Reports (UK)', jurisdiction: 'uk', tier: 'overseas_persuasive' },

  // New Zealand (Persuasive in Australia)
  NZSC: { normalizedCourtLevel: 'Supreme Court of New Zealand', jurisdiction: 'nz', tier: 'overseas_persuasive' },
  NZCA: { normalizedCourtLevel: 'Court of Appeal of New Zealand', jurisdiction: 'nz', tier: 'overseas_persuasive' },
  NZHC: { normalizedCourtLevel: 'High Court of New Zealand', jurisdiction: 'nz', tier: 'overseas_persuasive' },
  NZLR: { normalizedCourtLevel: 'New Zealand Law Reports', jurisdiction: 'nz', tier: 'overseas_persuasive' },
};

// Ordered longest-first keys for unambiguous matching inside citations.
const ORDERED_COURT_KEYS = Object.keys(COURT_PROFILES).sort((a, b) => b.length - a.length);

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const COURT_TOKEN_PATTERNS: Array<{ key: string; regex: RegExp }> = ORDERED_COURT_KEYS.map(
  (key) => ({
    key,
    regex: new RegExp(`(?:^|[\\s\\]\\),])(${escapeRegexLiteral(key)})(?=$|[\\s\\(\\[,;:])`, 'i'),
  })
);

/**
 * Deterministically identifies court/report series metadata from an AGLC4 citation
 * and optional descriptive courtLevel hint.
 */
export function detectCourtFromCitation(
  citation?: string,
  courtLevelHint?: string
): DetectedCourtInfo {
  const cit = coerceTrimmedString(citation);
  const hint = coerceTrimmedString(courtLevelHint);

  // 1. Exact court/series code match in citation
  if (cit) {
    for (const { key, regex } of COURT_TOKEN_PATTERNS) {
      if (regex.test(cit)) {
        const profile = COURT_PROFILES[key];
        return {
          courtCode: key,
          ...profile,
        };
      }
    }
  }

  // 2. Fallback to descriptive courtLevelHint text
  const combined = `${hint} ${cit}`.toLowerCase();
  if (combined.includes('high court of australia') || /\bhca\b/.test(combined)) {
    return { courtCode: 'HCA', ...COURT_PROFILES.HCA };
  }
  if (combined.includes('full court of the federal court') || /\bfcafc\b/.test(combined)) {
    return { courtCode: 'FCAFC', ...COURT_PROFILES.FCAFC };
  }
  if (combined.includes('nsw court of appeal') || combined.includes('court of appeal of new south wales') || /\bnswca\b/.test(combined)) {
    return { courtCode: 'NSWCA', ...COURT_PROFILES.NSWCA };
  }
  if (combined.includes('victorian court of appeal') || combined.includes('court of appeal of victoria') || /\bvsca\b/.test(combined)) {
    return { courtCode: 'VSCA', ...COURT_PROFILES.VSCA };
  }
  if (combined.includes('queensland court of appeal') || /\bqca\b/.test(combined)) {
    return { courtCode: 'QCA', ...COURT_PROFILES.QCA };
  }
  if (combined.includes('western australian court of appeal') || /\bwasca\b/.test(combined)) {
    return { courtCode: 'WASCA', ...COURT_PROFILES.WASCA };
  }
  if (combined.includes('south australian court of appeal') || /\bsasca\b|\bsascfc\b/.test(combined)) {
    return { courtCode: 'SASCA', ...COURT_PROFILES.SASCA };
  }
  if (combined.includes('federal court of australia') || /\bfca\b/.test(combined)) {
    return { courtCode: 'FCA', ...COURT_PROFILES.FCA };
  }
  if (combined.includes('supreme court of new south wales') || /\bnswsc\b/.test(combined)) {
    return { courtCode: 'NSWSC', ...COURT_PROFILES.NSWSC };
  }
  if (combined.includes('supreme court of victoria') || /\bvsc\b/.test(combined)) {
    return { courtCode: 'VSC', ...COURT_PROFILES.VSC };
  }
  if (combined.includes('supreme court of queensland') || /\bqsc\b/.test(combined)) {
    return { courtCode: 'QSC', ...COURT_PROFILES.QSC };
  }
  if (combined.includes('supreme court of western australia') || /\bwasc\b/.test(combined)) {
    return { courtCode: 'WASC', ...COURT_PROFILES.WASC };
  }
  if (combined.includes('supreme court of south australia') || /\bsasc\b/.test(combined)) {
    return { courtCode: 'SASC', ...COURT_PROFILES.SASC };
  }
  if (combined.includes('supreme court of tasmania') || /\btassc\b/.test(combined)) {
    return { courtCode: 'TASSC', ...COURT_PROFILES.TASSC };
  }
  if (combined.includes('supreme court of the act') || /\bactsc\b/.test(combined)) {
    return { courtCode: 'ACTSC', ...COURT_PROFILES.ACTSC };
  }
  if (combined.includes('supreme court of the northern territory') || /\bntsc\b/.test(combined)) {
    return { courtCode: 'NTSC', ...COURT_PROFILES.NTSC };
  }
  if (
    combined.includes('house of lords') ||
    combined.includes('privy council') ||
    combined.includes('uk supreme court') ||
    combined.includes('court of chancery') ||
    combined.includes('england and wales')
  ) {
    return { courtCode: 'UK', normalizedCourtLevel: hint || 'United Kingdom Court', jurisdiction: 'uk', tier: 'overseas_persuasive' };
  }
  if (combined.includes('new zealand')) {
    return { courtCode: 'NZ', normalizedCourtLevel: hint || 'New Zealand Court', jurisdiction: 'nz', tier: 'overseas_persuasive' };
  }

  return {
    courtCode: 'UNKNOWN',
    normalizedCourtLevel: hint || 'Unknown Court',
    jurisdiction: 'unknown',
    tier: 'unknown',
  };
}

export interface BindingHierarchyResult {
  bindingStatus: AuthorityBindingStatus;
  normalizedCourtLevel: string;
  courtCode: string;
  hierarchyRank: number;
  rationale: string;
}

/**
 * Deterministically computes bindingStatus from the Australian court hierarchy:
 *  - Overruled treatment -> 'overruled'
 *  - HCA -> 'binding' in every Australian jurisdiction (rank 1)
 *  - Full Court / Court of Appeal of target jurisdiction -> 'binding' (rank 2)
 *  - Interstate intermediate appellate court -> 'binding' under Farah Constructions v Say-Dee [2007] HCA 22
 *    on uniform national legislation and the common law of Australia unless plainly wrong (rank 3)
 *  - Single judge of target jurisdiction -> 'persuasive' (rank 4; comity unless plainly wrong)
 *  - Interstate single judge or tribunal -> 'persuasive' (rank 5)
 *  - UK / Privy Council / NZ / overseas courts -> 'persuasive' (rank 6; never binding in Australia)
 */
export function computeAustralianBindingStatus(params: {
  citation?: string;
  courtLevel?: string;
  targetJurisdiction: AustralianJurisdictionCode | string;
  judicialTreatment?: JudicialTreatment;
  kind?: 'case' | 'legislation';
  jurisdictionHint?: string;
}): BindingHierarchyResult {
  if (params.kind === 'legislation') {
    const jurLabel = formatStatuteJurisdictionLabel(
      params.jurisdictionHint || params.targetJurisdiction
    );
    return {
      bindingStatus: 'binding',
      normalizedCourtLevel: `Statute (${jurLabel})`,
      courtCode: 'STATUTE',
      hierarchyRank: 0,
      rationale: `Enacted ${jurLabel} legislation is binding statutory law.`,
    };
  }

  const target = normalizeAustralianJurisdiction(params.targetJurisdiction);
  const detected = detectCourtFromCitation(params.citation, params.courtLevel);

  if (params.judicialTreatment === 'overruled') {
    return {
      bindingStatus: 'overruled',
      normalizedCourtLevel: detected.normalizedCourtLevel,
      courtCode: detected.courtCode,
      hierarchyRank: 90,
      rationale: 'Authority has been overruled per citator judicial treatment.',
    };
  }

  if (detected.tier === 'apex_au') {
    return {
      bindingStatus: 'binding',
      normalizedCourtLevel: detected.normalizedCourtLevel,
      courtCode: detected.courtCode,
      hierarchyRank: 1,
      rationale: 'High Court of Australia authority is binding across all Australian jurisdictions.',
    };
  }

  if (detected.tier === 'intermediate_appellate_au') {
    if (detected.jurisdiction === target) {
      return {
        bindingStatus: 'binding',
        normalizedCourtLevel: detected.normalizedCourtLevel,
        courtCode: detected.courtCode,
        hierarchyRank: 2,
        rationale: `Intermediate appellate court of target jurisdiction (${target.toUpperCase()}) is binding on trial judges in ${target.toUpperCase()}.`,
      };
    }
    return {
      bindingStatus: 'binding',
      normalizedCourtLevel: detected.normalizedCourtLevel,
      courtCode: detected.courtCode,
      hierarchyRank: 3,
      rationale:
        'Interstate intermediate appellate court decision is binding on Australian trial courts under Farah Constructions Pty Ltd v Say-Dee Pty Ltd [2007] HCA 22 on uniform legislation and the common law of Australia unless plainly wrong.',
    };
  }

  if (detected.tier === 'superior_trial_au') {
    const isTarget = detected.jurisdiction === target;
    return {
      bindingStatus: 'persuasive',
      normalizedCourtLevel: detected.normalizedCourtLevel,
      courtCode: detected.courtCode,
      hierarchyRank: isTarget ? 4 : 5,
      rationale: isTarget
        ? `Single-judge superior court decision in target jurisdiction (${target.toUpperCase()}) is persuasive by judicial comity unless plainly wrong.`
        : 'Interstate single-judge superior court decision is persuasive only.',
    };
  }

  if (detected.tier === 'lower_or_tribunal_au') {
    return {
      bindingStatus: 'persuasive',
      normalizedCourtLevel: detected.normalizedCourtLevel,
      courtCode: detected.courtCode,
      hierarchyRank: 6,
      rationale: 'Lower court or tribunal decision is persuasive only.',
    };
  }

  if (detected.tier === 'overseas_persuasive') {
    return {
      bindingStatus: 'persuasive',
      normalizedCourtLevel: detected.normalizedCourtLevel,
      courtCode: detected.courtCode,
      hierarchyRank: 7,
      rationale:
        'Overseas authority (UK/Privy Council/NZ) is persuasive only in Australia and cannot override High Court of Australia doctrine.',
    };
  }

  return {
    bindingStatus: 'unknown',
    normalizedCourtLevel: detected.normalizedCourtLevel,
    courtCode: detected.courtCode,
    hierarchyRank: 99,
    rationale: 'Court level could not be deterministically resolved from citation or metadata.',
  };
}
