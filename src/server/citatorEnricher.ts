import type {
  AustralianJurisdictionCode,
  AuslawAdapterRunStatus,
  CauseOfActionSpec,
  EpistemicReport,
  EquitableInterestSpec,
  JudicialTreatment,
  LeadingAuthorityRecord,
  LegalDiscoveryPayload,
  PrecedentLineageEntry,
  QuarantinedCitationGap,
  ResolvedCitationRecord,
  GroundedSourceItem,
  StatutoryOverlaySpec,
  VerifiedAuthorityRef,
} from '../types/search.ts';
import {
  coerceTrimmedString,
  computeAustralianBindingStatus,
  detectCourtFromCitation,
} from '../lib/courtHierarchy.ts';
import { isGovAuDomain, isOfficialLegalDomain } from '../lib/aglc4Resolver.ts';
import type { AuslawApiClient } from './auslawAdapter.ts';

export interface StatutoryAuthorityTarget {
  act: string;
  jurisdiction: string;
  schedule?: string;
  section?: string;
}

export interface AuthorityCandidateMetadata {
  url?: string;
  caseName?: string;
  title?: string;
  court?: string | { code?: string; name?: string; level?: string };
  citation?: string;
  reportedCitation?: string;
  neutralCitation?: string;
  year?: string | number;
}

export function normalizeCandidateCourtString(court: unknown): string {
  if (typeof court === 'string') return court.trim();
  if (court && typeof court === 'object') {
    const rec = court as { code?: unknown; name?: unknown; level?: unknown };
    return (
      coerceTrimmedString(rec.code) ||
      coerceTrimmedString(rec.name) ||
      coerceTrimmedString(rec.level)
    );
  }
  return '';
}

function isNeutralCitation(citation: string): boolean {
  return /\[(?:1[5-9]|20)\d{2}\]\s+[A-Za-z]{2,12}\s+\d{1,5}/.test(coerceTrimmedString(citation));
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>
): Promise<void> {
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  let cursor = 0;
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        await worker(items[idx], idx);
      }
    })
  );
}

const GENERIC_PARTY_TOKENS = new Set([
  'the',
  'and',
  'for',
  'inc',
  'corp',
  'pty',
  'ltd',
  'limited',
  'australia',
  'holdings',
  'group',
  'investments',
]);

const BOILERPLATE_PARAGRAPH_PATTERNS: RegExp[] = [
  /^(?:barnet\s*jade|jade\.io|austlii|judgment|reasons\s+for\s+judgment|catchwords|headnote|counsel|solicitors?|coram|hearing\s+dates?|date\s+of\s+(?:judgment|order|hearing)|citation|court|before|between|plaintiff|defendant|appellant|respondent|applicant|order|orders)\b[:\s]*/i,
  /^page\s+\d+\s+of\s+\d+\b/i,
  /^\[?(?:1[5-9]|20)\d{2}\]?\s+(?:\d{1,4}\s+)?[A-Za-z]{2,10}\s+\d{1,5}\s*$/,
  /^https?:\/\/\S+$/i,
];

const PROCEDURAL_DEPRIORITIZE_PATTERN =
  /\b(?:High Court Rules|notice of contention|special leave|costs of the appeal|Rule\s+\d+\.\d+)/i;

/**
 * Selects the first substantive judgment paragraph from JADE paragraphs,
 * filtering out OCR/editorial/citator header boilerplate lines and preferring
 * paragraphs that match key terms when provided.
 */
export function selectSubstantiveParagraph(
  paragraphs: unknown[],
  keyTerms: string[] = []
): string | undefined {
  if (!Array.isArray(paragraphs) || paragraphs.length === 0) return undefined;

  const substantive: string[] = [];
  for (const rawPara of paragraphs) {
    const text =
      typeof rawPara === 'string'
        ? rawPara
        : rawPara && typeof rawPara === 'object' && typeof (rawPara as { text?: unknown }).text === 'string'
          ? (rawPara as { text: string }).text
          : '';
    const trimmed = text.replace(/\s+/g, ' ').trim();
    if (!trimmed) continue;
    if (BOILERPLATE_PARAGRAPH_PATTERNS.some((pat) => pat.test(trimmed))) continue;
    // Skip short all-caps / non-sentence header lines (e.g. "HIGH COURT OF AUSTRALIA")
    const isAllCaps = trimmed === trimmed.toUpperCase() && /[A-Z]/.test(trimmed);
    if (isAllCaps && trimmed.length < 100) continue;
    if (trimmed.length < 35 && !/[.!?]$/.test(trimmed)) continue;
    substantive.push(trimmed);
  }

  if (substantive.length === 0) return undefined;

  const nonProcedural = substantive.filter((p) => !PROCEDURAL_DEPRIORITIZE_PATTERN.test(p));

  const normalizedTerms = keyTerms
    .map((t) => coerceTrimmedString(t).toLowerCase())
    .filter((t) => t.length >= 3);
  if (normalizedTerms.length > 0) {
    const findBestMatch = (candidates: string[]): string | undefined => {
      let bestPara: string | undefined;
      let bestScore = 0;
      for (const para of candidates) {
        const lower = para.toLowerCase();
        let score = 0;
        for (const term of normalizedTerms) {
          if (lower.includes(term)) score += 1;
        }
        if (score > bestScore) {
          bestScore = score;
          bestPara = para;
        }
      }
      return bestPara;
    };

    const bestDoctrinal = findBestMatch(nonProcedural);
    if (bestDoctrinal) return bestDoctrinal;

    const bestAny = findBestMatch(substantive);
    if (bestAny) return bestAny;
  }

  return nonProcedural[0] ?? substantive[0];
}

export function isJadeSearchResultsUrl(url?: string): boolean {
  const raw = coerceTrimmedString(url);
  if (!raw) return false;
  return /jade\.io\/search\//i.test(raw);
}

function isGovAuDomainFromUrl(url: string): boolean {
  try {
    return isGovAuDomain(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * Parses a statutory authority target from citation + optional caseName.
 * Maps Australian Consumer Law / ACL to Competition and Consumer Act 2010 (Schedule 2, Cth).
 * Returns null for case law citations.
 */
export function parseStatutoryAuthorityTarget(
  citation: string,
  caseName?: string,
  fallbackJurisdiction = 'cth'
): StatutoryAuthorityTarget | null {
  const citText = coerceTrimmedString(citation);
  const nameText = coerceTrimmedString(caseName);
  const combined = [nameText, citText].filter(Boolean).join(' ').trim();
  if (!combined) return null;

  // Reject clear case citations unless they explicitly name an Act/ACL
  const isCaseCitation =
    /\[(?:1[5-9]|20)\d{2}\]\s+[A-Za-z]{2,10}\s+\d{1,5}/.test(citText) ||
    /(?:\((?:1[5-9]|20)\d{2}\)|\[(?:1[5-9]|20)\d{2}\])\s+(?:\d{1,4}\s+)?(?:CLR|ALR|FCR|FLR|NSWLR|VR|VLR|Qd R|SASR|WAR|ACSR|ATPR|BPR|ER|WLR|AC|Ch|KB|QB|App Cas|LR Ch App)\s+\d{1,5}/.test(
      citText
    );
  if (isCaseCitation) return null;

  const extractSchedule = (text: string): string | undefined => {
    const m = text.match(/\b(?:Schedule|Sch)\.?\s*(\d+[A-Za-z]?)\b/i);
    return m ? `Schedule ${m[1]}` : undefined;
  };

  const extractPrimarySection = (text: string): string | undefined => {
    const m = text.match(
      /\b(ss?|sections?|regs?|regulations?|cls?|clauses?)\.?\s*(\d+(?:-[A-Za-z0-9]+)?[A-Za-z0-9()]*(?:\([^)]+\))?)(?:\s*[–-]\s*\d+(?:-[A-Za-z0-9]+)?[A-Za-z0-9()]*)?/i
    );
    if (!m) return undefined;
    const prefix = m[1].toLowerCase();
    const captured = m[2];
    const isPluralPrefix =
      prefix === 'ss' ||
      prefix === 'sections' ||
      prefix === 'regs' ||
      prefix === 'regulations' ||
      prefix === 'cls' ||
      prefix === 'clauses';
    if (isPluralPrefix) {
      const rangeParts = captured.match(/^(\d+)-(\d+)$/);
      if (rangeParts && Number(rangeParts[2]) > Number(rangeParts[1])) {
        return rangeParts[1];
      }
    }
    return captured;
  };

  if (/\b(?:Australian\s+Consumer\s+Law|ACL)\b/i.test(combined)) {
    const section = extractPrimarySection(combined);
    return {
      act: 'Competition and Consumer Act 2010',
      schedule: 'Schedule 2',
      jurisdiction: 'cth',
      ...(section ? { section } : {}),
    };
  }

  if (/\b(?:National\s+Credit\s+Code|NCC)\b/i.test(combined)) {
    const section = extractPrimarySection(combined);
    return {
      act: 'National Consumer Credit Protection Act 2009',
      schedule: 'Schedule 1',
      jurisdiction: 'cth',
      ...(section ? { section } : {}),
    };
  }

  const actMatch = combined.match(
    /\b([A-Z][A-Za-z0-9'&-]{0,30}(?:\s+(?:of|and|the|for|in|on|to|with|by|at|or|as|a|an|\([A-Za-z0-9\s'&-]+\)|[A-Z][A-Za-z0-9'&-]{0,30})){0,14}\s+(?:Act|Code|Regulations?|Rules|Ordinance)\s+(?:1[5-9]|20)\d{2})(?:\s*\((Cth|NSW|Vic|Qld|WA|SA|Tas|ACT|NT)\))?/i
  );
  if (!actMatch) return null;

  const act = actMatch[1].replace(/\s+/g, ' ').trim();
  const jurisdiction = (actMatch[2] || fallbackJurisdiction || 'cth').toLowerCase();
  const remainder = combined.slice((actMatch.index ?? 0) + actMatch[0].length);
  const schedule = extractSchedule(remainder) || extractSchedule(combined);
  const section = extractPrimarySection(remainder) || extractPrimarySection(citText);

  return {
    act,
    jurisdiction,
    ...(schedule ? { schedule } : {}),
    ...(section ? { section } : {}),
  };
}

const INITIALISM_STOPWORDS = new Set([
  'of',
  'the',
  'and',
  'for',
  'in',
  'on',
  'to',
  'by',
  'at',
  'pty',
  'ltd',
  'limited',
  'inc',
  'corp',
  'plc',
]);

const DOCTRINAL_STOPWORDS = new Set([
  'that', 'this', 'with', 'from', 'into', 'under', 'over', 'must', 'where', 'when', 'which',
  'their', 'there', 'these', 'those', 'have', 'been', 'being', 'were', 'will', 'would',
  'could', 'should', 'shall', 'such', 'other', 'only', 'also', 'more', 'most', 'some',
  'than', 'then', 'they', 'them', 'what', 'whom', 'whose', 'each', 'both', 'either',
  'neither', 'between', 'among', 'against', 'within', 'without', 'through', 'during',
  'before', 'after', 'above', 'below', 'under', 'upon', 'about', 'cause', 'action',
  'claim', 'plaintiff', 'defendant', 'appellant', 'respondent', 'applicant', 'party',
  'parties', 'court', 'establish', 'established', 'establishing', 'prove', 'proved',
  'proving', 'proof', 'element', 'elements', 'legal', 'test', 'australian', 'australia',
  'common', 'law', 'equity', 'equitable', 'statutory', 'statute', 'act', 'section',
]);

function isPlaceholderOrBareYearCitation(cit?: string): boolean {
  const c = coerceTrimmedString(cit);
  if (!c) return true;
  if (/^unverified\b/i.test(c) || /unverified in retrieved sources/i.test(c)) return true;
  if (/^\(?\s*(?:1[5-9]|20)\d{2}\s*\)?$/.test(c)) return true;
  return false;
}

function isReportedCitation(cit?: string): boolean {
  const c = coerceTrimmedString(cit);
  return /(?:\((?:1[5-9]|20)\d{2}\)|\[(?:1[5-9]|20)\d{2}\])\s+(?:\d{1,4}\s+)?(?:CLR|ALR|FCR|FLR|NSWLR|VR|VLR|Qd R|SASR|WAR|ACSR|ATPR|BPR|ALJR|SR\s*\(NSW\)|Aust Torts Reports|ER|WLR|AC|Ch|KB|QB|App Cas|LR Ch App|NZLR|IR)\s+\d{1,5}\b/i.test(
    c
  );
}

function isRealCaseOrStatutoryCitation(cit?: string): boolean {
  const c = coerceTrimmedString(cit);
  if (isPlaceholderOrBareYearCitation(c)) return false;
  return isNeutralCitation(c) || isReportedCitation(c);
}

function stripPlaceholderAndBareYear(text?: string): string {
  const raw = coerceTrimmedString(text);
  if (!raw) return '';
  if (/^unverified\b/i.test(raw) || /^unverified in retrieved sources$/i.test(raw)) return '';
  return raw
    .replace(/\bunverified in retrieved sources\b/gi, ' ')
    .replace(/\bunverified\b/gi, ' ')
    .replace(/\(\s*(?:1[5-9]|20)\d{2}\s*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function computePartyInitialisms(segment: string): string[] {
  const words = coerceTrimmedString(segment)
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !INITIALISM_STOPWORDS.has(w.toLowerCase()));
  const out: string[] = [];
  if (words.length >= 2) {
    out.push(words.map((w) => w[0].toLowerCase()).join(''));
  }
  for (const w of words) {
    if (w.length >= 2 && w.length <= 6 && w === w.toUpperCase() && /[A-Z]/.test(w)) {
      out.push(w.toLowerCase());
    }
  }
  return Array.from(new Set(out));
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return 2;
  const dp: number[] = Array.from({ length: lb + 1 }, (_, j) => j);
  for (let i = 1; i <= la; i++) {
    let prev = dp[0];
    dp[0] = i;
    let rowMin = dp[0];
    for (let j = 1; j <= lb; j++) {
      const temp = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prev;
      } else {
        dp[j] = 1 + Math.min(prev, dp[j], dp[j - 1]);
      }
      prev = temp;
      if (dp[j] < rowMin) rowMin = dp[j];
    }
    if (rowMin > 1 && i < la) {
      // Early exit not strictly needed for short tokens, keep exact
    }
  }
  return dp[lb];
}

function isBareCitationOrCourtTitle(candTitle: string): boolean {
  if (
    /\s+v\.?\s+/i.test(candTitle) ||
    /\b(?:re|in\s+re|ex\s+parte|in\s+the\s+matter\s+of|the\s+queen|the\s+king)\b/i.test(candTitle)
  ) {
    return false;
  }
  const stripped = candTitle
    .replace(/\[(?:1[5-9]|20)\d{2}\]\s+[A-Za-z]{2,12}\s+\d{1,5}/g, ' ')
    .replace(
      /(?:\((?:1[5-9]|20)\d{2}\)|\[(?:1[5-9]|20)\d{2}\])\s+(?:\d{1,4}\s+)?(?:CLR|ALR|FCR|FLR|NSWLR|VR|VLR|Qd R|SASR|WAR|ACSR|ATPR|BPR|ALJR|SR\s*\(NSW\)|Aust Torts Reports|ER|WLR|AC|Ch|KB|QB|App Cas|LR Ch App|NZLR|IR)\s+\d{1,5}/gi,
      ' '
    )
    .replace(/\bJADE\s+Article\s+\d+\b/gi, ' ')
    .replace(
      /\b(?:high\s+court\s+of\s+australia|federal\s+court\s+of\s+australia|supreme\s+court(?:\s+of\s+(?:new\s+south\s+wales|victoria|queensland|western\s+australia|south\s+australia|tasmania|the\s+australian\s+capital\s+territory|the\s+northern\s+territory))?|court\s+of\s+appeal|full\s+court|privy\s+council|HCA|FCAFC|FCA|FamCAFC|FamCA|NSWCA|NSWCCA|NSWSC|VSCA|VSC|QCA|QSC|WASCA|WASC|SASCFC|SASC|TASFC|TASSC|ACTCA|ACTSC|NTCA|NTSC|UKPC|UKSC)\b/gi,
      ' '
    )
    .replace(
      /\b(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\b/gi,
      ' '
    )
    .replace(/\b\d{1,4}\b/g, ' ')
    .replace(/[^a-zA-Z\s]/g, ' ');
  const remainingWords = stripped
    .split(/\s+/)
    .map((w) => w.trim().toLowerCase())
    .filter((w) => w.length >= 2 && !INITIALISM_STOPWORDS.has(w) && !['court', 'australia', 'judgment', 'decision', 'case', 'order', 'reasons'].includes(w));
  return remainingWords.length <= 1;
}

function extractDistinctivePartyTokens(caseName?: string): string[] {
  const raw = coerceTrimmedString(caseName);
  if (!raw) return [];
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !GENERIC_PARTY_TOKENS.has(t));
}

function splitCasePartyTokens(caseName?: string): {
  leftRaw: string;
  rightRaw: string;
  leftTokens: string[];
  rightTokens: string[];
} | null {
  const raw = coerceTrimmedString(caseName);
  if (!raw) return null;
  const vsMatch = raw.match(/\s+v\.?\s+/i);
  if (!vsMatch || vsMatch.index === undefined) return null;
  const leftRaw = raw.slice(0, vsMatch.index);
  const rightRaw = raw.slice(vsMatch.index + vsMatch[0].length);
  return {
    leftRaw,
    rightRaw,
    leftTokens: extractDistinctivePartyTokens(leftRaw),
    rightTokens: extractDistinctivePartyTokens(rightRaw),
  };
}

const REPORTED_SERIES_PATTERN =
  'CLR|ALR|ALJR|FCR|FLR|NSWLR|VR|VLR|Qd R|SASR|WAR|Tas R|ACTLR|NTLR|ACSR|ATPR|BPR';

const TARGET_REPORTED_CITATION_REGEX = new RegExp(
  `(?:\\(((?:1[5-9]|20)\\d{2})\\)|\\[((?:1[5-9]|20)\\d{2})\\])\\s+(\\d{1,4})\\s+(${REPORTED_SERIES_PATTERN})\\s+(\\d{1,5})\\b`,
  'i'
);

const CANDIDATE_REPORTED_CITATION_REGEX = new RegExp(
  `(?:(?:\\(((?:1[5-9]|20)\\d{2})\\)|\\[((?:1[5-9]|20)\\d{2})\\])\\s+)?(\\d{1,4})\\s+(${REPORTED_SERIES_PATTERN})\\s+(\\d{1,5})\\b`,
  'i'
);

/**
 * Primary-decision URL & metadata guard preventing citing-case URLs, JADE search SPA URLs,
 * mismatched AustLII courts/years/numbers, or unrelated case titles from poisoning verification.
 */
export function doesCandidateMatchTargetAuthority(
  target: { citation: string; caseName?: string },
  candidate: AuthorityCandidateMetadata,
  options?: { allowReportedPageCorrection?: boolean }
): boolean {
  const allowPageCorrection = Boolean(options?.allowReportedPageCorrection);
  const url = coerceTrimmedString(candidate.url);
  if (url && isJadeSearchResultsUrl(url)) {
    return false;
  }

  const citText = coerceTrimmedString(target.citation);
  const neutralMatch = citText.match(/\[((?:1[5-9]|20)\d{2})\]\s+([A-Za-z]{2,12})\s+(\d{1,5})/);
  const reportedMatch = citText.match(TARGET_REPORTED_CITATION_REGEX);
  const yearMatch = citText.match(/\b(1[5-9]\d{2}|20\d{2})\b/);
  const targetYear = neutralMatch
    ? Number(neutralMatch[1])
    : reportedMatch
      ? Number(reportedMatch[1] || reportedMatch[2])
      : yearMatch
        ? Number(yearMatch[1])
        : undefined;
  const targetNum = neutralMatch ? neutralMatch[3] : undefined;

  const isClr = /(?:\(\d{4}\)|\[\d{4}\])\s+\d{1,4}\s+CLR\s+\d{1,5}\b/i.test(citText);
  const reportedSeries = reportedMatch ? reportedMatch[4].toUpperCase() : undefined;
  const allowPreAustraliaActPrivyCouncil =
    !neutralMatch &&
    (isClr || reportedSeries === 'ALJR') &&
    targetYear !== undefined &&
    targetYear <= 1987;
  const expectedCourt = neutralMatch
    ? neutralMatch[2].toUpperCase()
    : isClr || reportedSeries === 'ALJR'
      ? 'HCA'
      : reportedSeries === 'NSWLR'
        ? 'NSW'
        : reportedSeries === 'VR' || reportedSeries === 'VLR'
          ? 'V'
          : reportedSeries === 'QD R'
            ? 'Q'
            : reportedSeries === 'SASR'
              ? 'SASC'
              : reportedSeries === 'WAR'
                ? 'WA'
                : reportedSeries === 'TAS R'
                  ? 'TAS'
                  : reportedSeries === 'ACTLR'
                    ? 'ACT'
                    : reportedSeries === 'NTLR'
                      ? 'NT'
                      : undefined;

  const matchesExpectedCourt = (courtValue: string): boolean => {
    if (!expectedCourt) return true;
    if (
      allowPreAustraliaActPrivyCouncil &&
      (courtValue.includes('UKPC') ||
        courtValue.includes('PRIVY COUNCIL') ||
        courtValue === 'UK')
    ) {
      return true;
    }
    if (expectedCourt === 'NT') {
      return courtValue.startsWith('NT');
    }
    if (expectedCourt.length <= 2) {
      return courtValue.startsWith(expectedCourt) || courtValue.includes(expectedCourt);
    }
    return courtValue.includes(expectedCourt);
  };

  let urlYearFromAustlii: number | undefined;
  let urlCourtFromAustlii: string | undefined;
  if (url) {
    const austliiMatch = url.match(/\/au\/cases\/[a-z]+\/([A-Za-z0-9_]+)\/(\d{4})\/(\d+)\.html/i);
    if (austliiMatch) {
      const urlCourt = austliiMatch[1].toUpperCase();
      const urlYear = Number(austliiMatch[2]);
      const urlNum = austliiMatch[3];
      urlCourtFromAustlii = urlCourt;
      if (Number.isFinite(urlYear)) {
        urlYearFromAustlii = urlYear;
      }
      if (targetYear && Math.abs(urlYear - targetYear) > 1) {
        return false;
      }
      if (expectedCourt && !matchesExpectedCourt(urlCourt)) {
        return false;
      }
      if (targetNum && urlNum !== targetNum) {
        return false;
      }
    }
  }

  const candCitationStrings = [
    coerceTrimmedString(candidate.neutralCitation),
    coerceTrimmedString(candidate.reportedCitation),
    coerceTrimmedString(candidate.citation),
  ].filter(Boolean);

  let candYear: number | undefined;
  if (candidate.year !== undefined && candidate.year !== null && candidate.year !== '') {
    const parsedCandYear = Number(candidate.year);
    if (Number.isFinite(parsedCandYear)) {
      candYear = parsedCandYear;
      if (targetYear && Math.abs(candYear - targetYear) > 1) {
        return false;
      }
    }
  } else if (candCitationStrings.length > 0) {
    for (const cStr of candCitationStrings) {
      const candYearStr = cStr.match(/\b(1[5-9]\d{2}|20\d{2})\b/);
      if (candYearStr) {
        const parsedCandYear = Number(candYearStr[1]);
        if (Number.isFinite(parsedCandYear)) {
          candYear = parsedCandYear;
          if (targetYear && Math.abs(candYear - targetYear) > 1) {
            return false;
          }
          break;
        }
      }
    }
  }
  if (candYear === undefined && urlYearFromAustlii !== undefined) {
    candYear = urlYearFromAustlii;
  }

  if (allowPageCorrection) {
    if (targetYear === undefined || candYear === undefined || Math.abs(candYear - targetYear) > 1) {
      return false;
    }
  }

  if (neutralMatch) {
    for (const cStr of candCitationStrings) {
      const candNeutral = cStr.match(/\[((?:1[5-9]|20)\d{2})\]\s+([A-Za-z]{2,12})\s+(\d{1,5})/);
      if (candNeutral) {
        if (
          Math.abs(Number(candNeutral[1]) - Number(neutralMatch[1])) > 1 ||
          candNeutral[2].toUpperCase() !== neutralMatch[2].toUpperCase() ||
          candNeutral[3] !== neutralMatch[3]
        ) {
          return false;
        }
      }
    }
  }

  let sawCandidateReported = false;
  if (reportedMatch) {
    for (const cStr of candCitationStrings) {
      const candReported = cStr.match(CANDIDATE_REPORTED_CITATION_REGEX);
      if (candReported) {
        sawCandidateReported = true;
        if (
          candReported[3] !== reportedMatch[3] ||
          candReported[4].toUpperCase() !== reportedMatch[4].toUpperCase() ||
          (!allowPageCorrection && candReported[5] !== reportedMatch[5])
        ) {
          return false;
        }
      }
    }
  }

  const rawCandCourt = normalizeCandidateCourtString(candidate.court);
  const detectedCandCourt = rawCandCourt
    ? detectCourtFromCitation(undefined, rawCandCourt)
    : undefined;
  let candCourt = (
    detectedCandCourt && detectedCandCourt.courtCode !== 'UNKNOWN'
      ? detectedCandCourt.courtCode
      : rawCandCourt
  ).toUpperCase();
  if (!candCourt) {
    for (const cStr of candCitationStrings) {
      const candNeutral = cStr.match(/\[((?:1[5-9]|20)\d{2})\]\s+([A-Za-z]{2,12})\s+(\d{1,5})/);
      if (candNeutral) {
        candCourt = candNeutral[2].toUpperCase();
        break;
      }
    }
  }
  if (!candCourt && urlCourtFromAustlii) {
    candCourt = urlCourtFromAustlii;
  }
  if (expectedCourt && candCourt && !matchesExpectedCourt(candCourt)) {
    return false;
  }
  if (allowPageCorrection && reportedMatch && !sawCandidateReported && expectedCourt) {
    if (!candCourt || !matchesExpectedCourt(candCourt)) {
      return false;
    }
  }

  const candTitle = coerceTrimmedString(candidate.caseName || candidate.title);
  if (allowPageCorrection && (!candTitle || isBareCitationOrCourtTitle(candTitle))) {
    return false;
  }
  if (candTitle && !isBareCitationOrCourtTitle(candTitle)) {
    const targetCaptions = coerceTrimmedString(target.caseName)
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    if (allowPageCorrection && targetCaptions.length === 0) {
      return false;
    }
    const candCaptions = candTitle
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);

    const yearsCompatibleForTypo =
      !allowPageCorrection &&
      targetYear !== undefined &&
      candYear !== undefined &&
      Math.abs(candYear - targetYear) <= 1;

    const matchSideTokens = (
      targetSideRaw: string,
      targetTokens: string[],
      candText: string,
      candTokens: string[],
      candInits: string[],
      allowTypo: boolean
    ): boolean => {
      const candLower = candText.toLowerCase().replace(/[^a-z0-9\s]/g, ' ');
      if (targetTokens.some((tok) => candLower.includes(tok))) return true;
      const targetInits = computePartyInitialisms(targetSideRaw);
      if (
        targetInits.some((init) => candTokens.includes(init) || candInits.includes(init)) ||
        candInits.some((init) => targetTokens.includes(init))
      ) {
        return true;
      }
      if (allowTypo) {
        for (const tTok of targetTokens) {
          if (tTok.length < 5) continue;
          for (const cTok of candTokens) {
            if (cTok.length >= 4 && levenshteinDistance(tTok, cTok) <= 1) {
              return true;
            }
          }
        }
      }
      return false;
    };

    const matchCaptionPair = (tCap: string, cCap: string): boolean => {
      const cSplit = splitCasePartyTokens(cCap);
      const cFullLower = cCap.toLowerCase().replace(/[^a-z0-9\s]/g, ' ');
      const cFullTokens = cFullLower.split(/\s+/).filter((t) => t.length >= 2);
      const cLeftTokens = cSplit ? cSplit.leftRaw.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((t) => t.length >= 2) : cFullTokens;
      const cRightTokens = cSplit ? cSplit.rightRaw.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((t) => t.length >= 2) : cFullTokens;
      const cLeftInits = cSplit ? computePartyInitialisms(cSplit.leftRaw) : computePartyInitialisms(cCap);
      const cRightInits = cSplit ? computePartyInitialisms(cSplit.rightRaw) : computePartyInitialisms(cCap);

      const splitSides = splitCasePartyTokens(tCap);
      if (splitSides && splitSides.leftTokens.length > 0 && splitSides.rightTokens.length > 0) {
        const leftExact = matchSideTokens(splitSides.leftRaw, splitSides.leftTokens, cCap, cLeftTokens, cLeftInits, false);
        const rightExact = matchSideTokens(splitSides.rightRaw, splitSides.rightTokens, cCap, cRightTokens, cRightInits, false);
        if (leftExact && rightExact) return true;
        if (yearsCompatibleForTypo) {
          if (leftExact && matchSideTokens(splitSides.rightRaw, splitSides.rightTokens, cCap, cRightTokens, cRightInits, true)) {
            return true;
          }
          if (rightExact && matchSideTokens(splitSides.leftRaw, splitSides.leftTokens, cCap, cLeftTokens, cLeftInits, true)) {
            return true;
          }
        }
        return false;
      }

      const targetTokens = extractDistinctivePartyTokens(tCap);
      if (targetTokens.length > 0) {
        return matchSideTokens(tCap, targetTokens, cCap, cFullTokens, computePartyInitialisms(cCap), false);
      }
      return true;
    };

    if (targetCaptions.length > 0) {
      const anyPairMatched = targetCaptions.some((tCap) =>
        candCaptions.some((cCap) => matchCaptionPair(tCap, cCap))
      );
      if (!anyPairMatched) {
        return false;
      }
    }
  }

  return true;
}

export interface CitatorCheckEvidence {
  citation: string;
  canonicalCitation?: string;
  citationCorrected?: boolean;
  jadeDoctrinalText?: string;
  citatorVerified: boolean;
  judicialTreatment: JudicialTreatment;
  kind?: 'case' | 'legislation';
  jurisdiction?: string;
  verifiedUrl?: string;
  jadeArticleId?: string;
  pinpointExcerpt?: string;
  court?: string;
  caseName?: string;
}

function normalizeCitationKey(cit: string): string {
  return coerceTrimmedString(cit)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.,;]+$/g, '')
    .trim();
}

function compactAlnum(str: string): string {
  return coerceTrimmedString(str).toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Infers judicial treatment from citator text/signals deterministically.
 */
export function inferJudicialTreatment(
  signals: Array<string | undefined | null>
): JudicialTreatment {
  const joined = signals
    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    .join(' ')
    .toLowerCase();

  if (!joined) return 'unverified';
  if (/\boverrul(?:ed|ing)\b|\breversed\b|\bnot\s+followed\b|\babrogated\b/.test(joined)) {
    return 'overruled';
  }
  if (/\bdoubt(?:ed|ing)\b|\bquestion(?:ed|ing)\b|\bdisapproved\b|\bcriticis(?:ed|ed)\b/.test(joined)) {
    return 'doubted';
  }
  if (/\bdistinguish(?:ed|ing)\b/.test(joined)) {
    return 'distinguished';
  }
  if (/\bapplied\b|\bapplying\b/.test(joined)) {
    return 'applied';
  }
  if (/\bfollowed\b|\bfollowing\b|\baffirmed\b|\bapproved\b|\bcited\b|\breferred\b|\bgood\s+law\b/.test(joined)) {
    return 'followed';
  }
  return 'followed';
}

function matchGroundedSourceEvidence(
  citation: string,
  caseName: string | undefined,
  resolvedCitations: ResolvedCitationRecord[],
  sources: GroundedSourceItem[]
): { verifiedInSources: boolean; officialDomainVerified: boolean; verifiedUrl?: string } {
  const citNorm = normalizeCitationKey(citation);
  const citCompact = compactAlnum(citation);
  const combinedLabel = [coerceTrimmedString(caseName), coerceTrimmedString(citation)]
    .filter(Boolean)
    .join(' ')
    .trim();
  const combinedNorm = normalizeCitationKey(combinedLabel);
  const combinedCompact = compactAlnum(combinedLabel);
  const statutoryTarget = parseStatutoryAuthorityTarget(citation, caseName);

  // 1. Direct match in server-side resolved AGLC4 citations
  const matchedResolved = resolvedCitations.find((rc) => {
    if (!rc.resolved || !rc.source?.uri) return false;
    const rcNorm = normalizeCitationKey(rc.normalized);
    const rcCompact = compactAlnum(rc.normalized);
    if (rc.kind === 'legislation') {
      return (
        (citNorm && rcNorm === citNorm) ||
        (combinedNorm && rcNorm === combinedNorm) ||
        (citCompact.length >= 6 && (rcCompact.includes(citCompact) || citCompact.includes(rcCompact))) ||
        (combinedCompact.length >= 6 &&
          (rcCompact.includes(combinedCompact) || combinedCompact.includes(rcCompact)))
      );
    }
    const citationMatches =
      (citNorm && rcNorm === citNorm) ||
      (citCompact.length >= 6 && (rcCompact.includes(citCompact) || citCompact.includes(rcCompact)));
    if (!citationMatches) return false;
    return doesCandidateMatchTargetAuthority(
      { citation, caseName },
      { url: rc.source.uri, title: rc.source.title }
    );
  });

  if (matchedResolved?.source?.uri) {
    return {
      verifiedInSources: true,
      officialDomainVerified: Boolean(matchedResolved.isOfficialDomain),
      verifiedUrl: matchedResolved.source.uri,
    };
  }

  // 2. Direct citation match in retrieved grounded search sources (strictly non-blocked)
  const activeSources = sources.filter((s) => s.filterStatus !== 'blocked' && s.uri);
  for (const src of activeSources) {
    const hay = `${src.title || ''} ${src.uri || ''}`.toLowerCase();
    const hayCompact = compactAlnum(hay);
    if (statutoryTarget) {
      const domain = src.domain || '';
      const isOfficialLegislationDomain =
        isOfficialLegalDomain(domain) &&
        (isGovAuDomain(domain) || domain.toLowerCase().includes('legislation.'));
      if (!isOfficialLegislationDomain) continue;
      const actTokens = statutoryTarget.act
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 4);
      const actMatched = actTokens.length > 0 && actTokens.every((t) => hay.includes(t));
      const secMatched = !statutoryTarget.section || hay.includes(statutoryTarget.section.toLowerCase());
      if (
        (citCompact.length >= 6 && hayCompact.includes(citCompact)) ||
        (combinedCompact.length >= 6 && hayCompact.includes(combinedCompact)) ||
        (actMatched && secMatched)
      ) {
        return {
          verifiedInSources: true,
          officialDomainVerified: true,
          verifiedUrl: src.uri,
        };
      }
      continue;
    }

    if (
      citCompact.length >= 6 &&
      hayCompact.includes(citCompact) &&
      doesCandidateMatchTargetAuthority({ citation, caseName }, { url: src.uri, title: src.title })
    ) {
      return {
        verifiedInSources: true,
        officialDomainVerified: isOfficialLegalDomain(src.domain || ''),
        verifiedUrl: src.uri,
      };
    }
  }

  // 3. Fallback: exact party-vs-party case name AND year present in an official legal source
  const citText = coerceTrimmedString(citation);
  const caseNameText = coerceTrimmedString(caseName);
  const yearMatch = citText.match(/\b(1[5-9]\d{2}|20\d{2})\b/);
  if (caseNameText && caseNameText.includes(' v ') && yearMatch) {
    const tokens = caseNameText
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 4 && !['pty', 'ltd', 'limited', 'australia', 'commonwealth'].includes(t));
    if (tokens.length >= 2) {
      for (const src of activeSources) {
        if (!isOfficialLegalDomain(src.domain || '')) continue;
        if (!doesCandidateMatchTargetAuthority({ citation, caseName }, { url: src.uri, title: src.title })) {
          continue;
        }
        const hay = `${src.title || ''} ${src.uri || ''}`.toLowerCase();
        const matches = tokens.filter((t) => hay.includes(t)).length;
        if (matches >= 2 && hay.includes(yearMatch[1])) {
          return {
            verifiedInSources: true,
            officialDomainVerified: true,
            verifiedUrl: src.uri,
          };
        }
      }
    }
  }

  return {
    verifiedInSources: false,
    officialDomainVerified: false,
  };
}

function extractParagraphNumber(pinpoint?: string): number | undefined {
  const text = coerceTrimmedString(pinpoint);
  if (!text) return undefined;
  const m = text.match(/\d{1,5}/);
  return m ? Number(m[0]) : undefined;
}

/**
 * Pure, deterministic fail-closed quarantine & enrichment engine.
 *
 * Non-negotiable invariant:
 * No authority may remain in `leadingAuthorities[]`, `precedentLineage[]`, or
 * `elements[].verifiedAuthorities[]` unless verified against either:
 *   - `:9025` citator evidence (`citatorVerified: true`), OR
 *   - Retrieved grounded primary/official sources (`verifiedInSources: true` with a `verifiedUrl`).
 *
 * Every unverified authority is stripped and quarantined into `quarantinedCitations[]`
 * AND appended to `coverageGaps[]` with `reason: "unverified_citation"`.
 */
export function quarantineAndEnrichDiscoveryPayload(params: {
  payload: LegalDiscoveryPayload;
  targetJurisdiction: AustralianJurisdictionCode;
  resolvedCitations: ResolvedCitationRecord[];
  sources: GroundedSourceItem[];
  citatorEvidenceMap?: Map<string, CitatorCheckEvidence>;
}): {
  payload: LegalDiscoveryPayload;
  quarantinedCount: number;
  verifiedCount: number;
} {
  const { payload, targetJurisdiction, resolvedCitations, sources } = params;
  const citatorMap = params.citatorEvidenceMap || new Map<string, CitatorCheckEvidence>();

  const quarantined: QuarantinedCitationGap[] = [...(payload.quarantinedCitations || [])];
  const quarantinedKeys = new Set<string>(
    quarantined.map((q) => `${q.sourceField}:${normalizeCitationKey(q.citation || q.caseName || '')}`)
  );
  const gapLines = new Set<string>(payload.coverageGaps || []);

  let verifiedCount = 0;

  const pushQuarantine = (entry: QuarantinedCitationGap) => {
    const citationText = coerceTrimmedString(entry.citation);
    const caseNameText = coerceTrimmedString(entry.caseName);
    const key = `${entry.sourceField}:${normalizeCitationKey(citationText || caseNameText)}`;
    if (!quarantinedKeys.has(key)) {
      quarantinedKeys.add(key);
      quarantined.push({
        ...entry,
        citation: citationText || caseNameText || 'Unknown citation',
        caseName: caseNameText || undefined,
      });
    }
    const label = [caseNameText, citationText].filter(Boolean).join(' ').trim() || 'Unknown citation';
    gapLines.add(
      `[unverified_citation] Quarantined unverified authority "${label}" from ${entry.sourceField} (reason: "unverified_citation"): ${entry.detail}`
    );
  };

  const evaluateAuthority = (
    citation: string,
    caseName: string | undefined,
    courtHint: string | undefined
  ) => {
    const citText = coerceTrimmedString(citation);
    const caseNameText = coerceTrimmedString(caseName) || undefined;
    const courtHintText = coerceTrimmedString(courtHint) || undefined;
    const citKey = normalizeCitationKey(citText);
    const nameKey = normalizeCitationKey(caseNameText || '');
    const compositeKey = `${citKey}::${nameKey}`;
    const citator =
      citatorMap.get(compositeKey) ||
      (citKey && !isPlaceholderOrBareYearCitation(citText) ? citatorMap.get(citKey) : undefined);
    const grounded = matchGroundedSourceEvidence(citText, caseNameText, resolvedCitations, sources);

    const citatorVerified = Boolean(citator?.citatorVerified);
    const verified = citatorVerified || Boolean(grounded.verifiedInSources && grounded.verifiedUrl);

    const judicialTreatment: JudicialTreatment =
      citatorVerified && citator?.kind === 'legislation'
        ? 'followed'
        : citatorVerified
          ? citator!.judicialTreatment
          : verified
            ? 'followed'
            : 'unverified';

    const effectiveCitationForHierarchy = citator?.canonicalCitation || citText;
    const hierarchy = computeAustralianBindingStatus({
      citation: effectiveCitationForHierarchy,
      courtLevel: coerceTrimmedString(citator?.court) || courtHintText,
      targetJurisdiction,
      judicialTreatment,
      kind: citator?.kind,
      jurisdictionHint: citator?.jurisdiction,
    });

    const verifiedUrl = citator?.verifiedUrl || grounded.verifiedUrl;
    return {
      verified,
      citatorVerified,
      verifiedInSources: grounded.verifiedInSources || citatorVerified,
      officialDomainVerified:
        grounded.officialDomainVerified ||
        Boolean(verifiedUrl && (() => {
          try {
            return isOfficialLegalDomain(new URL(verifiedUrl).hostname);
          } catch {
            return false;
          }
        })()) ||
        Boolean(citator?.jadeArticleId),
      judicialTreatment,
      bindingStatus: hierarchy.bindingStatus,
      normalizedCourtLevel: hierarchy.normalizedCourtLevel,
      verifiedUrl,
      jadeArticleId: citator?.jadeArticleId,
      pinpointExcerpt: citator?.pinpointExcerpt,
      canonicalCitation: citator?.canonicalCitation,
      citationCorrected: Boolean(citator?.citationCorrected),
      jadeDoctrinalText: citator?.jadeDoctrinalText,
    };
  };

  const shouldBackPopulateCitation = (existingCit?: string, existingName?: string): boolean => {
    const c = coerceTrimmedString(existingCit);
    if (isPlaceholderOrBareYearCitation(c)) return true;
    const n = coerceTrimmedString(existingName);
    if (n && normalizeCitationKey(c) === normalizeCitationKey(n) && !isRealCaseOrStatutoryCitation(c)) {
      return true;
    }
    return false;
  };

  // 1. Enrich & fail-closed filter leadingAuthorities[]
  const cleanLeadingAuthorities: LeadingAuthorityRecord[] = [];
  for (const auth of payload.leadingAuthorities || []) {
    const evalRes = evaluateAuthority(auth.neutralCitation, auth.caseName, auth.courtLevel);
    if (!evalRes.verified) {
      pushQuarantine({
        citation: auth.neutralCitation || auth.caseName,
        caseName: auth.caseName,
        sourceField: 'leadingAuthorities',
        reason: 'unverified_citation',
        detail:
          'Not verified against retrieved grounded primary/official sources or AusLaw :9025 citator.',
      });
      continue;
    }
    verifiedCount += 1;
    cleanLeadingAuthorities.push({
      ...auth,
      neutralCitation:
        evalRes.canonicalCitation &&
        (evalRes.citationCorrected || shouldBackPopulateCitation(auth.neutralCitation, auth.caseName))
          ? evalRes.canonicalCitation
          : auth.neutralCitation,
      courtLevel: evalRes.normalizedCourtLevel || auth.courtLevel,
      bindingStatus: evalRes.bindingStatus,
      verifiedInSources: evalRes.verifiedInSources,
      officialDomainVerified: evalRes.officialDomainVerified,
      citatorVerified: evalRes.citatorVerified,
      judicialTreatment: evalRes.judicialTreatment,
      verifiedUrl: evalRes.verifiedUrl,
      jadeArticleId: evalRes.jadeArticleId,
      pinpointExcerpt: evalRes.pinpointExcerpt,
    });
  }

  // 2. Enrich & fail-closed filter precedentLineage[]
  const cleanPrecedentLineage: PrecedentLineageEntry[] = [];
  for (const entry of payload.precedentLineage || []) {
    const evalRes = evaluateAuthority(entry.citation, entry.authority, entry.court);
    if (!evalRes.verified) {
      pushQuarantine({
        citation: entry.citation || entry.authority,
        caseName: entry.authority,
        sourceField: 'precedentLineage',
        reason: 'unverified_citation',
        detail:
          'Precedent lineage citation could not be verified in retrieved primary sources or citator.',
      });
      continue;
    }
    verifiedCount += 1;
    cleanPrecedentLineage.push({
      ...entry,
      citation:
        evalRes.canonicalCitation &&
        (evalRes.citationCorrected || shouldBackPopulateCitation(entry.citation, entry.authority))
          ? evalRes.canonicalCitation
          : entry.citation,
      court: evalRes.normalizedCourtLevel || entry.court,
      verifiedUrl: evalRes.verifiedUrl || entry.verifiedUrl,
      jadeArticleId: evalRes.jadeArticleId,
      citatorVerified: evalRes.citatorVerified,
      judicialTreatment: evalRes.judicialTreatment,
      bindingStatus: evalRes.bindingStatus,
      pinpointExcerpt: evalRes.pinpointExcerpt,
    });
  }

  // 3. Helper for element-level verifiedAuthorities[] (with Post-Citator Doctrinal Coherence Guard & JADE dedupe)
  const filterElementAuthorities = (
    auths: VerifiedAuthorityRef[],
    sourceField: string,
    parentName?: string,
    elementMeta?: { label?: string; legalTest?: string; standardOfProof?: string }
  ): VerifiedAuthorityRef[] => {
    const kept: VerifiedAuthorityRef[] = [];
    const seenIndexByKey = new Map<string, number>();

    const buildDedupeKey = (entry: VerifiedAuthorityRef): string | undefined => {
      const jadeId = coerceTrimmedString(entry.jadeArticleId);
      if (jadeId) return `jade:${jadeId}`;
      const normUrl = coerceTrimmedString(entry.verifiedUrl).toLowerCase().replace(/\/+$/, '');
      if (normUrl) return `url:${normUrl}`;
      return undefined;
    };

    const mergeRicherAuthority = (
      existing: VerifiedAuthorityRef,
      incoming: VerifiedAuthorityRef
    ): VerifiedAuthorityRef => {
      const existingExcerpt = coerceTrimmedString(existing.pinpointExcerpt);
      const incomingExcerpt = coerceTrimmedString(incoming.pinpointExcerpt);
      const preferIncoming =
        (incomingExcerpt.length > 0 && existingExcerpt.length === 0) ||
        (incomingExcerpt.length > existingExcerpt.length && existingExcerpt.length > 0) ||
        (incomingExcerpt.length === existingExcerpt.length &&
          Boolean(incoming.citatorVerified) &&
          !existing.citatorVerified);
      const primary = preferIncoming ? incoming : existing;
      const secondary = preferIncoming ? existing : incoming;
      return {
        ...secondary,
        ...primary,
        pinpointExcerpt: primary.pinpointExcerpt || secondary.pinpointExcerpt,
        judicialTreatment: primary.judicialTreatment || secondary.judicialTreatment,
        bindingStatus: primary.bindingStatus || secondary.bindingStatus,
        verifiedUrl: primary.verifiedUrl || secondary.verifiedUrl,
        jadeArticleId: primary.jadeArticleId || secondary.jadeArticleId,
        courtLevel: primary.courtLevel || secondary.courtLevel,
      };
    };

    for (const ref of auths || []) {
      const evalRes = evaluateAuthority(ref.citation, ref.caseName, ref.courtLevel);
      if (!evalRes.verified) {
        pushQuarantine({
          citation: ref.citation || ref.caseName,
          caseName: ref.caseName,
          sourceField,
          reason: 'unverified_citation',
          detail:
            'Element authority failed verification against retrieved primary sources and citator.',
        });
        continue;
      }

      // Post-Citator Doctrinal Coherence Guard
      if (evalRes.jadeDoctrinalText && evalRes.jadeDoctrinalText.length >= 200) {
        const isBriginshawExempt =
          elementMeta?.standardOfProof === 'briginshaw_s140_2' &&
          /briginshaw/i.test(`${ref.caseName || ''} ${ref.citation || ''}`);
        if (!isBriginshawExempt) {
          const partyTokens = new Set(
            extractDistinctivePartyTokens(ref.caseName).map((t) => t.toLowerCase())
          );
          const doctrinalTokens = Array.from(
            new Set(
              `${parentName || ''} ${elementMeta?.label || ''} ${elementMeta?.legalTest || ''}`
                .toLowerCase()
                .replace(/[^a-z0-9\s]/g, ' ')
                .split(/\s+/)
                .filter(
                  (tok) =>
                    tok.length >= 4 &&
                    !DOCTRINAL_STOPWORDS.has(tok) &&
                    !GENERIC_PARTY_TOKENS.has(tok) &&
                    !partyTokens.has(tok)
                )
            )
          );
          if (doctrinalTokens.length >= 3) {
            const jadeLower = evalRes.jadeDoctrinalText.toLowerCase();
            const jadeWords = jadeLower.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
            const hasOverlap = doctrinalTokens.some((tok) => {
              if (jadeLower.includes(tok)) return true;
              if (tok.length >= 5) {
                const prefix = tok.slice(0, 5);
                return jadeWords.some((jw) => jw.startsWith(prefix));
              }
              return false;
            });
            if (!hasOverlap) {
              gapLines.add(
                `[doctrinal_mismatch] Omitted "${ref.caseName || ref.citation}" (${ref.citation}) from ${sourceField} due to zero doctrinal overlap with JADE catchwords/opening paragraphs.`
              );
              continue;
            }
          }
        }
      }

      const candidate: VerifiedAuthorityRef = {
        ...ref,
        citation:
          evalRes.canonicalCitation &&
          (evalRes.citationCorrected || shouldBackPopulateCitation(ref.citation, ref.caseName))
            ? evalRes.canonicalCitation
            : ref.citation,
        courtLevel: evalRes.normalizedCourtLevel || ref.courtLevel,
        verifiedUrl: evalRes.verifiedUrl || ref.verifiedUrl,
        jadeArticleId: evalRes.jadeArticleId,
        citatorVerified: evalRes.citatorVerified,
        judicialTreatment: evalRes.judicialTreatment,
        bindingStatus: evalRes.bindingStatus,
        pinpointExcerpt: evalRes.pinpointExcerpt,
      };

      const dedupeKey = buildDedupeKey(candidate);
      if (dedupeKey && seenIndexByKey.has(dedupeKey)) {
        const existingIdx = seenIndexByKey.get(dedupeKey)!;
        kept[existingIdx] = mergeRicherAuthority(kept[existingIdx], candidate);
        continue;
      }

      verifiedCount += 1;
      if (dedupeKey) {
        seenIndexByKey.set(dedupeKey, kept.length);
      }
      kept.push(candidate);
    }
    return kept;
  };

  const cleanCausesOfAction: CauseOfActionSpec[] = (payload.causesOfAction || []).map((coa) => ({
    ...coa,
    elements: (coa.elements || []).map((el) => ({
      ...el,
      verifiedAuthorities: filterElementAuthorities(
        el.verifiedAuthorities || [],
        `causesOfAction.${coa.id}.elements.${el.elementKey}.verifiedAuthorities`,
        coa.name,
        { label: el.label, legalTest: el.legalTest, standardOfProof: el.standardOfProof }
      ),
    })),
  }));

  const cleanEquitableInterests: EquitableInterestSpec[] = (payload.equitableInterests || []).map(
    (eq) => ({
      ...eq,
      elements: (eq.elements || []).map((el) => ({
        ...el,
        verifiedAuthorities: filterElementAuthorities(
          el.verifiedAuthorities || [],
          `equitableInterests.${eq.id}.elements.${el.elementKey}.verifiedAuthorities`,
          eq.name,
          { label: el.label, legalTest: el.legalTest, standardOfProof: el.standardOfProof }
        ),
      })),
    })
  );

  // 4. Scrub unverified strings from equitableBarsAndDefences[].keyAuthorities
  const verifiedAuthLabels = new Set<string>();
  const registerVerifiedLabel = (cit?: string, name?: string) => {
    const cNorm = normalizeCitationKey(cit || '');
    const nNorm = normalizeCitationKey(name || '');
    if (cNorm) verifiedAuthLabels.add(cNorm);
    if (nNorm) verifiedAuthLabels.add(nNorm);
  };
  for (const a of cleanLeadingAuthorities) registerVerifiedLabel(a.neutralCitation, a.caseName);
  for (const p of cleanPrecedentLineage) registerVerifiedLabel(p.citation, p.authority);
  for (const c of cleanCausesOfAction) {
    for (const el of c.elements || []) {
      for (const a of el.verifiedAuthorities || []) registerVerifiedLabel(a.citation, a.caseName);
    }
  }
  for (const eq of cleanEquitableInterests) {
    for (const el of eq.elements || []) {
      for (const a of el.verifiedAuthorities || []) registerVerifiedLabel(a.citation, a.caseName);
    }
  }
  for (const [, ev] of citatorMap.entries()) {
    if (ev.citatorVerified) registerVerifiedLabel(ev.citation, ev.caseName);
  }

  const isVerifiedBarAuthorityString = (rawAuth: string): boolean => {
    const trimmed = coerceTrimmedString(rawAuth);
    if (!trimmed) return false;
    const norm = normalizeCitationKey(trimmed);
    if (verifiedAuthLabels.has(norm)) return true;
    for (const label of verifiedAuthLabels) {
      if (label.length >= 6 && (norm.includes(label) || label.includes(norm))) {
        return true;
      }
    }
    const evalRes = evaluateAuthority(trimmed, trimmed, undefined);
    return evalRes.verified;
  };

  const cleanEquitableBarsAndDefences = (payload.equitableBarsAndDefences || []).map((bar) => ({
    ...bar,
    keyAuthorities: (bar.keyAuthorities || []).filter((ka) => isVerifiedBarAuthorityString(ka)),
  }));

  // 5. Prune orphan leadingAuthorities unreferenced by any cause, equitable interest, precedent lineage, or defence
  //    when negatively treated (overruled/doubted/distinguished) or unlinked (no verifiedUrl & no jadeArticleId)
  const linkedCitationOrNameKeys = new Set<string>();
  const addLinkedKey = (cit?: string, name?: string) => {
    const cNorm = normalizeCitationKey(cit || '');
    const nNorm = normalizeCitationKey(name || '');
    if (cNorm) linkedCitationOrNameKeys.add(cNorm);
    if (nNorm) linkedCitationOrNameKeys.add(nNorm);
  };
  for (const p of cleanPrecedentLineage) addLinkedKey(p.citation, p.authority);
  for (const c of cleanCausesOfAction) {
    for (const el of c.elements || []) {
      for (const a of el.verifiedAuthorities || []) addLinkedKey(a.citation, a.caseName);
    }
  }
  for (const eq of cleanEquitableInterests) {
    for (const el of eq.elements || []) {
      for (const a of el.verifiedAuthorities || []) addLinkedKey(a.citation, a.caseName);
    }
  }
  for (const bar of cleanEquitableBarsAndDefences) {
    for (const ka of bar.keyAuthorities || []) addLinkedKey(ka, ka);
  }

  const prunedLeadingAuthorities = cleanLeadingAuthorities.filter((auth) => {
    const cNorm = normalizeCitationKey(auth.neutralCitation || '');
    const nNorm = normalizeCitationKey(auth.caseName || '');
    const isReferenced =
      (cNorm && linkedCitationOrNameKeys.has(cNorm)) ||
      (nNorm && linkedCitationOrNameKeys.has(nNorm)) ||
      Array.from(linkedCitationOrNameKeys).some(
        (k) => k.length >= 6 && ((cNorm && k.includes(cNorm)) || (nNorm && k.includes(nNorm)))
      );
    if (isReferenced) return true;
    const isNegativelyTreated =
      auth.judicialTreatment === 'overruled' ||
      auth.judicialTreatment === 'doubted';
    const isUnlinked = !auth.verifiedUrl && !auth.jadeArticleId;
    return !(isNegativelyTreated || isUnlinked);
  });

  const sourceResolvedCitations = Array.isArray(payload.resolvedCitations)
    ? payload.resolvedCitations
    : resolvedCitations;
  const reconciledResolvedCitations = sourceResolvedCitations
    .map((rc) => {
      const rawKey = normalizeCitationKey(rc.raw || '');
      const normKey = normalizeCitationKey(rc.normalized || '');
      const hintKey = normalizeCitationKey(rc.precedingCaseHint || '');
      const ev =
        (normKey && !isPlaceholderOrBareYearCitation(rc.normalized || '')
          ? citatorMap.get(normKey)
          : undefined) ||
        (rawKey && !isPlaceholderOrBareYearCitation(rc.raw || '')
          ? citatorMap.get(rawKey)
          : undefined) ||
        (normKey && hintKey ? citatorMap.get(`${normKey}::${hintKey}`) : undefined) ||
        (rawKey && hintKey ? citatorMap.get(`${rawKey}::${hintKey}`) : undefined);

      if (ev && ev.citatorVerified === true && ev.verifiedUrl) {
        let hostname = rc.source?.domain || '';
        try {
          hostname = new URL(ev.verifiedUrl).hostname;
        } catch {
          // keep existing domain fallback
        }
        return {
          ...rc,
          resolved: true,
          citatorVerified: true,
          isOfficialDomain: true,
          source: {
            ...(rc.source || {
              index: 0,
              title: ev.caseName || rc.normalized,
              domain: hostname,
            }),
            uri: ev.verifiedUrl,
          },
        };
      }
      return rc;
    })
    .filter((rc) => Boolean(rc.resolved || rc.citatorVerified));

  const sanitizedPayload = sanitizeQuarantinedAuthoritiesFromPayload({
    ...payload,
    resolvedCitations: reconciledResolvedCitations,
    leadingAuthorities: prunedLeadingAuthorities,
    precedentLineage: cleanPrecedentLineage,
    causesOfAction: cleanCausesOfAction,
    equitableInterests: cleanEquitableInterests,
    equitableBarsAndDefences: cleanEquitableBarsAndDefences,
    quarantinedCitations: quarantined,
    coverageGaps: Array.from(gapLines),
  });

  return {
    payload: sanitizedPayload,
    quarantinedCount: quarantined.length,
    verifiedCount,
  };
}

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const STATUTORY_TITLE_PROTECTION_REGEX =
  /\b(?:Australian\s+Consumer\s+Law(?:\s*\(Cth\))?|National\s+Credit\s+Code(?:\s*\(Cth\))?|[A-Z][A-Za-z0-9'&-]{0,30}(?:\s+(?:of|and|the|for|in|on|to|with|by|at|or|as|a|an|\([A-Za-z0-9\s'&-]{1,45}\)|[A-Z][A-Za-z0-9'&-]{0,30})){0,14}\s+(?:Act|Code|Regulations?|Rules|Ordinance)\s+(?:1[5-9]|20)\d{2}(?:\s*\((?:Cth|NSW|Vic|Qld|WA|SA|Tas|ACT|NT)\))?)/g;

function extractFullCaptionScrubBase(rawName: string): string | null {
  const trimmed = coerceTrimmedString(rawName);
  if (!trimmed) return null;
  const hasCaptionSignal =
    /\s+v\.?\s+/i.test(trimmed) ||
    /^(?:re|in\s+re|ex\s+parte|in\s+the\s+matter\s+of)\s+/i.test(trimmed);
  if (!hasCaptionSignal) return null;
  return trimmed
    .replace(
      /(?:\s+(?:Pty|Ltd|Limited|plc|Inc|Corp|Holdings|Group|\(No\s*\d+\)))+\s*$/gi,
      ''
    )
    .trim();
}

/**
 * Deterministically scrubs genuinely quarantined authorities from all doctrinal prose fields,
 * resolvedCitations[], and epistemic rationale/freshness summaries while preserving
 * quarantinedCitations[] and coverageGaps[] untouched.
 */
export function sanitizeQuarantinedAuthoritiesFromPayload(
  payload: LegalDiscoveryPayload,
  epistemic?: EpistemicReport
): LegalDiscoveryPayload {
  const quarantinedList = payload.quarantinedCitations || [];

  const survivingKeys = new Set<string>();
  const registerSurviving = (cit?: string, name?: string) => {
    const cKey = normalizeCitationKey(cit || '');
    const nKey = normalizeCitationKey(name || '');
    if (cKey) survivingKeys.add(cKey);
    if (nKey) survivingKeys.add(nKey);
  };
  for (const a of payload.leadingAuthorities || []) {
    registerSurviving(a.neutralCitation, a.caseName);
  }
  for (const p of payload.precedentLineage || []) {
    registerSurviving(p.citation, p.authority);
  }
  for (const c of payload.causesOfAction || []) {
    for (const el of c.elements || []) {
      for (const a of el.verifiedAuthorities || []) {
        registerSurviving(a.citation, a.caseName);
      }
    }
  }
  for (const eq of payload.equitableInterests || []) {
    for (const el of eq.elements || []) {
      for (const a of el.verifiedAuthorities || []) {
        registerSurviving(a.citation, a.caseName);
      }
    }
  }

  const genuineQuarantined = quarantinedList.filter((q) => {
    const cKey = normalizeCitationKey(q.citation || '');
    const nKey = normalizeCitationKey(q.caseName || '');
    return !(cKey && survivingKeys.has(cKey)) && !(nKey && survivingKeys.has(nKey));
  });

  if (genuineQuarantined.length === 0) {
    if (!Array.isArray(payload.resolvedCitations)) return payload;
    return {
      ...payload,
      resolvedCitations: payload.resolvedCitations.filter((rc) =>
        Boolean(rc.resolved || rc.citatorVerified)
      ),
    };
  }

  const quarantinedCitKeys = new Set<string>();
  const quarantinedNameKeys = new Set<string>();
  const scrubPatterns: RegExp[] = [];
  const seenPatternSources = new Set<string>();

  const addPattern = (regexSource: string, flags = 'gi') => {
    if (!regexSource || seenPatternSources.has(regexSource)) return;
    seenPatternSources.add(regexSource);
    scrubPatterns.push(new RegExp(regexSource, flags));
  };

  const trailingCorpSuffixPattern =
    '(?:\\s+(?:Pty|Ltd|Limited|plc|Inc|Corp|Holdings|Group|\\(No\\s*\\d+\\)))*';

  for (const q of genuineQuarantined) {
    const cit = coerceTrimmedString(q.citation);
    const name = coerceTrimmedString(q.caseName);
    const cKey = normalizeCitationKey(cit);
    const nKey = normalizeCitationKey(name);
    if (cKey) quarantinedCitKeys.add(cKey);
    if (nKey) quarantinedNameKeys.add(nKey);

    const realCit = isRealCaseOrStatutoryCitation(cit) ? cit : '';
    const captionBase = extractFullCaptionScrubBase(name);

    if (captionBase && realCit && captionBase.toLowerCase() !== realCit.toLowerCase()) {
      const capPat = `${escapeRegexLiteral(captionBase)}${trailingCorpSuffixPattern}`;
      addPattern(`\\(\\s*${capPat}\\s+${escapeRegexLiteral(realCit)}\\s*\\)`);
      addPattern(`${capPat}\\s+${escapeRegexLiteral(realCit)}`);
    }
    if (realCit) {
      addPattern(`\\(\\s*${escapeRegexLiteral(realCit)}\\s*\\)`);
      addPattern(escapeRegexLiteral(realCit));
    }
    if (captionBase && captionBase.length >= 4) {
      const capPat = `${escapeRegexLiteral(captionBase)}${trailingCorpSuffixPattern}`;
      addPattern(`\\(\\s*${capPat}\\s*\\)`);
      addPattern(capPat);
    }
    if (/^unverified in retrieved sources$/i.test(cit) || /^unverified in retrieved sources$/i.test(name)) {
      addPattern(escapeRegexLiteral('Unverified in retrieved sources'));
    }
  }

  // Sort longest pattern source first so full CaseName+Citation matches before shorter tokens
  scrubPatterns.sort((a, b) => b.source.length - a.source.length);

  const scrubText = (input: string | undefined): string => {
    if (!input) return '';
    const protectedStatutes: string[] = [];
    let out = input.replace(STATUTORY_TITLE_PROTECTION_REGEX, (match) => {
      const token = `__STATUTE_PROTECT_${protectedStatutes.length}__`;
      protectedStatutes.push(match);
      return token;
    });
    for (const pat of scrubPatterns) {
      out = out.replace(pat, ' ');
    }
    out = out.replace(/__STATUTE_PROTECT_(\d+)__/g, (_, idx) => protectedStatutes[Number(idx)] || '');
    return out
      .replace(
        /\(\s*(?:(?:First|Second|Third)\s+)?(?:Limb|Rule|Branch|Principle|Test|Doctrine)\s+of[\s,;:-]*\)/gi,
        ' '
      )
      .replace(/\(\s*(?:of|in|under|per|by)[\s,;:-]*\)/gi, ' ')
      .replace(/\(\s*[,;:\s]*\)/g, ' ')
      .replace(/\(\s*;\s*/g, '(')
      .replace(/\s*;\s*\)/g, ')')
      .replace(/\b(?:governed by|remoteness under|pursuant to)\s*(?=[.;,]|$)/gi, ' ')
      .replace(/[—–-]\s*\bvs?\.?\b\s*(?=[.;,)]|$)/gi, ' ')
      .replace(/,\s*,+/g, ',')
      .replace(/\s+([,;:.!?])/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
  };

  const scrubOptional = (input: string | undefined): string | undefined => {
    if (input === undefined) return undefined;
    return scrubText(input);
  };

  if (epistemic) {
    if (epistemic.confidenceRationale) {
      epistemic.confidenceRationale = scrubText(epistemic.confidenceRationale);
    }
    if (epistemic.dataFreshness?.summary) {
      epistemic.dataFreshness.summary = scrubText(epistemic.dataFreshness.summary);
    }
  }

  const scrubbedResolvedCitations = Array.isArray(payload.resolvedCitations)
    ? payload.resolvedCitations.filter((rc) => {
        if (!rc.resolved && !rc.citatorVerified) return false;
        const rawKey = normalizeCitationKey(rc.raw || '');
        const normKey = normalizeCitationKey(rc.normalized || '');
        const hintKey = normalizeCitationKey(rc.precedingCaseHint || '');
        if (rawKey && quarantinedCitKeys.has(rawKey)) return false;
        if (normKey && quarantinedCitKeys.has(normKey)) return false;
        if (hintKey && quarantinedNameKeys.has(hintKey)) return false;
        return true;
      })
    : undefined;

  return {
    ...payload,
    ...(scrubbedResolvedCitations !== undefined ? { resolvedCitations: scrubbedResolvedCitations } : {}),
    causesOfAction: (payload.causesOfAction || []).map((coa) => ({
      ...coa,
      causationAndRemotenessTest: scrubOptional(coa.causationAndRemotenessTest),
      elements: (coa.elements || []).map((el) => ({
        ...el,
        label: scrubText(el.label),
        legalTest: scrubText(el.legalTest),
        requiredFactualPredicate: scrubText(el.requiredFactualPredicate),
        causationAndRemotenessTest: scrubOptional(el.causationAndRemotenessTest),
      })),
    })),
    equitableInterests: (payload.equitableInterests || []).map((eq) => ({
      ...eq,
      thresholdRequirements: (eq.thresholdRequirements || []).map((t) => scrubText(t)).filter(Boolean),
      priorityAndNoticeRules: scrubOptional(eq.priorityAndNoticeRules),
      elements: (eq.elements || []).map((el) => ({
        ...el,
        label: scrubText(el.label),
        legalTest: scrubText(el.legalTest),
        requiredFactualPredicate: scrubText(el.requiredFactualPredicate),
        causationAndRemotenessTest: scrubOptional(el.causationAndRemotenessTest),
      })),
    })),
    jurisdictionalDivergences: (payload.jurisdictionalDivergences || []).map((jd) => ({
      ...jd,
      topic: scrubText(jd.topic),
      australianPosition: scrubText(jd.australianPosition),
      divergentPosition: scrubText(jd.divergentPosition),
      leadingAustralianAuthority: scrubText(jd.leadingAustralianAuthority),
      practicalImpact: scrubText(jd.practicalImpact),
    })),
    equitableBarsAndDefences: (payload.equitableBarsAndDefences || []).map((bar) => ({
      ...bar,
      appliesTo: (bar.appliesTo || []).map((a) => scrubText(a)).filter(Boolean),
      elementsOrTest: scrubText(bar.elementsOrTest),
      keyAuthorities: (bar.keyAuthorities || []).map((ka) => scrubText(ka)).filter(Boolean),
    })),
    remediesAndPriorities: (payload.remediesAndPriorities || []).map((rem) => ({
      ...rem,
      remedy: scrubText(rem.remedy),
      doubleRecoveryBar: scrubOptional(rem.doubleRecoveryBar),
      priorityAndThirdPartyRules: scrubOptional(rem.priorityAndThirdPartyRules),
      statuteOrEquityBasis: scrubText(rem.statuteOrEquityBasis),
      quantifiedLedgerApplication: scrubOptional(rem.quantifiedLedgerApplication),
    })),
    statutoryOverlays: (payload.statutoryOverlays || []).map((ov) => ({
      ...ov,
      effectOnNonStatutoryClaim: scrubText(ov.effectOnNonStatutoryClaim),
    })),
    limitationPeriods: (payload.limitationPeriods || []).map((lp) => scrubText(lp)).filter(Boolean),
    limitationPeriodDetails: (payload.limitationPeriodDetails || []).map((lpd) => ({
      ...lpd,
      claimOrDoctrine: scrubText(lpd.claimOrDoctrine),
      period: scrubText(lpd.period),
      statuteOrEquitableRule: scrubText(lpd.statuteOrEquitableRule),
      triggerEvent: scrubText(lpd.triggerEvent),
      fraudOrConcealmentPostponement: scrubOptional(lpd.fraudOrConcealmentPostponement),
      equitableLachesAnalogy: scrubOptional(lpd.equitableLachesAnalogy),
      asAtVerificationNote: scrubOptional(lpd.asAtVerificationNote),
    })),
    commentary: (payload.commentary || []).map((c) => scrubText(c)).filter(Boolean),
  };
}

/**
 * Live post-extraction `:9025` citator verification & point-in-time statutory overlay pass.
 * Cross-checks every unique extracted citation against verified `:9025` routes:
 *  - GET /api/citations/validate?citation=<cit>&jade_only=false
 *  - GET /api/citations/search?citation=<cit>
 *  - GET /api/citations/citing-cases?caseName=<name>&limit=20&offset=0
 *  - GET /api/jade/case/{article_id}?start_paragraph=1&max_paragraphs=100
 *  - POST /api/fetch/excerpt
 *  - POST /v1/extract-sections (when asAtDate is set)
 */
export async function enrichAndQuarantineWithAuslaw(params: {
  payload: LegalDiscoveryPayload;
  targetJurisdiction: AustralianJurisdictionCode;
  resolvedCitations: ResolvedCitationRecord[];
  sources: GroundedSourceItem[];
  auslawClient: AuslawApiClient | null;
  auslawReachable: boolean;
  requestedExplicitly: boolean;
  asAtDate?: string;
  casesFoundFromRetrieval?: number;
}): Promise<{
  payload: LegalDiscoveryPayload;
  adapterStatus: AuslawAdapterRunStatus;
}> {
  const {
    payload,
    targetJurisdiction,
    resolvedCitations,
    sources,
    auslawClient,
    auslawReachable,
    requestedExplicitly,
    asAtDate,
    casesFoundFromRetrieval = 0,
  } = params;

  const citatorMap = new Map<string, CitatorCheckEvidence>();
  let citationsChecked = 0;
  let citationsVerified = 0;
  let sectionsVerifiedAsAt = 0;

  if (auslawClient && auslawReachable) {
    type AuthorityPillar =
      | 'leadingAuthorities'
      | 'precedentLineage'
      | 'causesOfAction'
      | 'equitableInterests'
      | 'equitableBarsAndDefences';

    // Collect unique citations + optional caseName, pinpoint, & doctrinal proposition across all authority containers
    const uniqueTargets = new Map<
      string,
      {
        citation: string;
        caseName?: string;
        pinpoint?: string;
        proposition?: string;
        pillar: AuthorityPillar;
      }
    >();

    const addTarget = (
      citation?: string,
      caseName?: string,
      pinpoint?: string,
      proposition?: string,
      pillar: AuthorityPillar = 'leadingAuthorities'
    ) => {
      const citText = coerceTrimmedString(citation);
      const caseNameText = coerceTrimmedString(caseName);
      const citNorm = normalizeCitationKey(citText);
      const nameNorm = normalizeCitationKey(caseNameText);
      if (!citNorm && !nameNorm) return;
      const compositeKey = `${citNorm}::${nameNorm}`;
      const propText = coerceTrimmedString(proposition) || undefined;
      const existing = uniqueTargets.get(compositeKey);
      if (!existing) {
        uniqueTargets.set(compositeKey, {
          citation: citText || caseNameText,
          caseName: caseNameText || undefined,
          pinpoint: coerceTrimmedString(pinpoint) || undefined,
          proposition: propText,
          pillar,
        });
      } else if (!existing.proposition && propText) {
        existing.proposition = propText;
      }
    };

    for (const a of payload.leadingAuthorities || []) {
      addTarget(a.neutralCitation, a.caseName, undefined, undefined, 'leadingAuthorities');
    }
    for (const p of payload.precedentLineage || []) {
      addTarget(p.citation, p.authority, p.pinpointParagraph, p.proposition, 'precedentLineage');
    }
    for (const c of payload.causesOfAction || []) {
      for (const el of c.elements || []) {
        const elemProp = [el.label, el.legalTest].filter(Boolean).join(' ');
        for (const a of el.verifiedAuthorities || []) {
          addTarget(a.citation, a.caseName, a.pinpointParagraph, elemProp, 'causesOfAction');
        }
      }
    }
    for (const eq of payload.equitableInterests || []) {
      for (const el of eq.elements || []) {
        const elemProp = [el.label, el.legalTest].filter(Boolean).join(' ');
        for (const a of el.verifiedAuthorities || []) {
          addTarget(a.citation, a.caseName, a.pinpointParagraph, elemProp, 'equitableInterests');
        }
      }
    }
    for (const bar of payload.equitableBarsAndDefences || []) {
      for (const rawKa of bar.keyAuthorities || []) {
        const ka = coerceTrimmedString(rawKa);
        if (!ka) continue;
        const statTarget = parseStatutoryAuthorityTarget(ka, undefined, targetJurisdiction);
        if (statTarget) {
          addTarget(ka, undefined, undefined, bar.elementsOrTest, 'equitableBarsAndDefences');
          continue;
        }
        const citMatch =
          ka.match(/\[(?:1[5-9]|20)\d{2}\]\s+[A-Za-z]{2,12}\s+\d{1,5}/) ||
          ka.match(
            /(?:\((?:1[5-9]|20)\d{2}\)|\[(?:1[5-9]|20)\d{2}\])\s+(?:\d{1,4}\s+)?(?:CLR|ALR|FCR|FLR|NSWLR|VR|VLR|Qd R|SASR|WAR|ACSR|ATPR|BPR|ALJR|SR\s*\(NSW\)|Aust Torts Reports|ER|WLR|AC|Ch|KB|QB|App Cas|LR Ch App|NZLR|IR)\s+\d{1,5}/i
          );
        if (citMatch && citMatch.index !== undefined && citMatch.index > 0) {
          const parsedName = ka.slice(0, citMatch.index).replace(/[,;:\s]+$/, '').trim();
          const parsedCit = citMatch[0].trim();
          addTarget(parsedCit, parsedName, undefined, bar.elementsOrTest, 'equitableBarsAndDefences');
        } else {
          addTarget(ka, ka, undefined, bar.elementsOrTest, 'equitableBarsAndDefences');
        }
      }
    }

    // Cap live citator calls to 50 distinct citations with bounded concurrency (6)
    const targets = Array.from(uniqueTargets.entries()).slice(0, 50);
    citationsChecked = targets.length;
    const jadePropositionCountByPillar = new Map<AuthorityPillar, number>();

    await runWithConcurrency(targets, 6, async ([citKey, target]) => {
        try {
          const statutoryTarget = parseStatutoryAuthorityTarget(
            target.citation,
            target.caseName,
            targetJurisdiction
          );

          if (statutoryTarget) {
            let isVerified = false;
            let verifiedUrl: string | undefined;
            let pinpointExcerpt: string | undefined;

            if (statutoryTarget.section) {
              let secRes = await auslawClient.getLegislationSection({
                act: statutoryTarget.act,
                section: statutoryTarget.section,
                ...(statutoryTarget.schedule ? { schedule: statutoryTarget.schedule } : {}),
                jurisdiction: statutoryTarget.jurisdiction,
                ...(asAtDate ? { as_at: asAtDate } : {}),
              });
              const strippedAct = statutoryTarget.act
                .replace(/\s*\((?:Cth|NSW|Vic|Qld|WA|SA|Tas|ACT|NT)\)\s*$/i, '')
                .trim();
              if (
                (!secRes.ok || !secRes.data || !(secRes.data.text || secRes.data.excerpt) || secRes.data.found === false) &&
                strippedAct !== statutoryTarget.act
              ) {
                secRes = await auslawClient.getLegislationSection({
                  act: strippedAct,
                  section: statutoryTarget.section,
                  ...(statutoryTarget.schedule ? { schedule: statutoryTarget.schedule } : {}),
                  jurisdiction: statutoryTarget.jurisdiction,
                  ...(asAtDate ? { as_at: asAtDate } : {}),
                });
              }

              if (secRes.ok && secRes.data && secRes.data.found !== false) {
                const rawText = coerceTrimmedString(secRes.data.text || secRes.data.excerpt);
                if (rawText) {
                  isVerified = true;
                  pinpointExcerpt = rawText.slice(0, 420);
                  const respUrl = coerceTrimmedString(
                    secRes.data.source_url ||
                      secRes.data.document_url ||
                      secRes.data.canonical_url ||
                      secRes.data.url
                  );
                  if (respUrl && isGovAuDomainFromUrl(respUrl)) {
                    verifiedUrl = respUrl;
                  }
                }
              }
            } else {
              const docType = /\b(regulations?|rules)\b/i.test(statutoryTarget.act) ? 'regulation' : 'act';
              const extRes = await auslawClient.extractSections({
                jurisdiction: statutoryTarget.jurisdiction,
                title: statutoryTarget.act,
                ...(asAtDate ? { as_at: asAtDate } : {}),
                ...(statutoryTarget.schedule ? { schedule: statutoryTarget.schedule } : {}),
                sections: [],
                document_type: docType,
              });
              if (extRes.ok && extRes.data) {
                const firstFound = Array.isArray(extRes.data.sections)
                  ? extRes.data.sections.find((s) => s.found !== false && Boolean(s.text))
                  : undefined;
                if (firstFound?.text) {
                  isVerified = true;
                  pinpointExcerpt = firstFound.text.trim().slice(0, 420);
                  if (firstFound.url && isGovAuDomainFromUrl(firstFound.url)) {
                    verifiedUrl = firstFound.url;
                  }
                }
              }
            }

            if (isVerified) {
              citationsVerified += 1;
              sectionsVerifiedAsAt += 1;
              if (!verifiedUrl) {
                const groundedStatute = matchGroundedSourceEvidence(
                  target.citation,
                  target.caseName,
                  resolvedCitations,
                  sources
                );
                if (groundedStatute.verifiedUrl && isGovAuDomainFromUrl(groundedStatute.verifiedUrl)) {
                  verifiedUrl = groundedStatute.verifiedUrl;
                }
              }
            }

            citatorMap.set(citKey, {
              citation: target.citation,
              citatorVerified: isVerified,
              judicialTreatment: isVerified ? 'followed' : 'unverified',
              kind: 'legislation',
              jurisdiction: statutoryTarget.jurisdiction,
              verifiedUrl: verifiedUrl || undefined,
              pinpointExcerpt,
              caseName: target.caseName || statutoryTarget.act,
            });
            return;
          }

          const isLiteralUnverified =
            /^unverified\b/i.test(target.citation) ||
            /unverified in retrieved sources/i.test(target.citation);
          const isBareYearCit = /^\(?\s*(?:1[5-9]|20)\d{2}\s*\)?$/.test(target.citation);
          const bareYearMatch = target.citation.match(/\b(1[5-9]\d{2}|20\d{2})\b/);
          const cleanLookupCaseName = stripPlaceholderAndBareYear(target.caseName);
          const cleanLookupTarget = {
            citation: target.citation,
            caseName: cleanLookupCaseName || target.caseName,
          };

          const extractValOutcome = (
            res: Awaited<ReturnType<AuslawApiClient['validateCitation']>>,
            requireCaseNameForMatch = false,
            matchOptions?: { allowReportedPageCorrection?: boolean }
          ) => {
            const d = res.data;
            const url =
              coerceTrimmedString(d?.canonical_url || d?.public_mnc_url || d?.url) || undefined;
            const caseName =
              coerceTrimmedString(d?.case_name) || coerceTrimmedString(d?.caseName) || undefined;
            const courtStr = normalizeCandidateCourtString(d?.court) || undefined;
            const citStr = coerceTrimmedString(d?.citation || d?.normalized) || undefined;
            const rawRecord = d as Record<string, unknown> | undefined;
            const neutralCand = coerceTrimmedString(
              rawRecord?.neutralCitation ||
                rawRecord?.neutral_citation ||
                rawRecord?.mnc
            );
            const reportedCand = coerceTrimmedString(
              rawRecord?.reported_citation || rawRecord?.reportedCitation
            );
            const canonicalCand = matchOptions?.allowReportedPageCorrection
              ? coerceTrimmedString(
                  reportedCand ||
                    neutralCand ||
                    rawRecord?.aglc4_citation ||
                    d?.normalized ||
                    d?.citation
                )
              : coerceTrimmedString(
                  neutralCand ||
                    rawRecord?.aglc4_citation ||
                    reportedCand ||
                    d?.normalized ||
                    d?.citation
                );
            const matches =
              (!requireCaseNameForMatch || Boolean(caseName)) &&
              doesCandidateMatchTargetAuthority(
                cleanLookupTarget,
                {
                  url,
                  caseName,
                  court: courtStr,
                  citation: citStr,
                  neutralCitation: neutralCand || undefined,
                  reportedCitation: reportedCand || undefined,
                  year: rawRecord?.year as string | number | undefined,
                },
                matchOptions
              );
            const verified = Boolean(
              matches &&
                res.ok &&
                d &&
                (d.valid === true ||
                  d.verified === true ||
                  d.exists === true ||
                  (d.ok === true && Boolean(url || d.article_id || d.jade_article_id)))
            );
            const articleId =
              matches && d?.jade_article_id !== undefined
                ? String(d.jade_article_id)
                : matches && d?.article_id !== undefined
                  ? String(d.article_id)
                  : undefined;
            return {
              d,
              url,
              caseName,
              courtStr,
              matches,
              verified,
              articleId,
              canonicalCitation: isRealCaseOrStatutoryCitation(canonicalCand)
                ? canonicalCand
                : undefined,
            };
          };

          let valOutcome: ReturnType<typeof extractValOutcome> = {
            d: undefined,
            url: undefined,
            caseName: undefined,
            courtStr: undefined,
            matches: false,
            verified: false,
            articleId: undefined,
            canonicalCitation: undefined,
          };

          if (!isLiteralUnverified && !isBareYearCit) {
            // Fast-tier validation first (jade_only=true); only fall back to jade_only=false for neutral citations
            let valRes = await auslawClient.validateCitation(target.citation, true);
            valOutcome = extractValOutcome(valRes, false);
            if (!valOutcome.verified && isNeutralCitation(target.citation)) {
              valRes = await auslawClient.validateCitation(target.citation, false);
              valOutcome = extractValOutcome(valRes, false);
            }
          }

          let isVerified = valOutcome.verified;
          let citationCorrected = false;
          let verifiedUrl = valOutcome.matches ? valOutcome.url : undefined;
          let jadeArticleId = valOutcome.articleId;
          let court = valOutcome.matches ? valOutcome.courtStr : undefined;
          let canonicalCitation = valOutcome.matches ? valOutcome.canonicalCitation : undefined;
          let resolvedCaseName =
            cleanLookupCaseName ||
            target.caseName ||
            (valOutcome.matches ? valOutcome.caseName : undefined);
          const treatmentSignals: Array<string | undefined> = valOutcome.matches
            ? [valOutcome.d?.treatment, valOutcome.d?.authority_currency]
            : [];
          let validatedNameAndJadeUrl = Boolean(
            isVerified && valOutcome.caseName && verifiedUrl && /jade\.io/i.test(verifiedUrl)
          );

          // Secondary check via GET /api/citations/search if validate didn't confirm a matching URL/article
          const searchQueryText =
            isLiteralUnverified || isBareYearCit
              ? [cleanLookupCaseName, bareYearMatch?.[1]].filter(Boolean).join(' ').trim()
              : target.citation;
          if ((!isVerified || !verifiedUrl) && searchQueryText) {
            const searchRes = await auslawClient.searchCitation(searchQueryText);
            if (searchRes.ok && searchRes.data) {
              const sData = searchRes.data as Record<string, unknown>;
              const resultsArr = Array.isArray(sData.results) ? sData.results : [];
              const matchedHit = resultsArr.find((item) => {
                if (!item || typeof item !== 'object') return false;
                const rec = item as Record<string, unknown>;
                const recArticleId = rec.article_id ?? rec.jade_article_id;
                const recParallelMnc = coerceTrimmedString(
                  rec.neutralCitation || rec.neutral_citation || rec.mnc
                );
                const hasRecoveryAnchor =
                  (recArticleId !== undefined &&
                    recArticleId !== null &&
                    String(recArticleId).trim() !== '') ||
                  Boolean(recParallelMnc);
                const hitUrl =
                  coerceTrimmedString(rec.canonical_url || rec.public_mnc_url || rec.url) ||
                  undefined;
                return doesCandidateMatchTargetAuthority(cleanLookupTarget, {
                  url:
                    hasRecoveryAnchor && hitUrl && isJadeSearchResultsUrl(hitUrl)
                      ? undefined
                      : hitUrl,
                  caseName: coerceTrimmedString(rec.case_name || rec.caseName) || undefined,
                  title: coerceTrimmedString(rec.title) || undefined,
                  court: rec.court as AuthorityCandidateMetadata['court'],
                  reportedCitation:
                    coerceTrimmedString(rec.reported_citation || rec.reportedCitation) || undefined,
                  neutralCitation: recParallelMnc || undefined,
                  year: rec.year as string | number | undefined,
                });
              }) as Record<string, unknown> | undefined;

              if (matchedHit) {
                const hitArticleId = matchedHit.article_id ?? matchedHit.jade_article_id;
                const hitParallelMnc = coerceTrimmedString(
                  matchedHit.neutralCitation || matchedHit.neutral_citation || matchedHit.mnc
                );
                const hitReported = coerceTrimmedString(
                  matchedHit.reported_citation || matchedHit.reportedCitation
                );
                const hitUrl = coerceTrimmedString(
                  matchedHit.canonical_url || matchedHit.public_mnc_url || matchedHit.url
                );

                if (hitArticleId !== undefined && hitArticleId !== null && String(hitArticleId).trim()) {
                  isVerified = true;
                  if (!jadeArticleId) jadeArticleId = String(hitArticleId);
                  verifiedUrl =
                    verifiedUrl ||
                    (hitUrl && !isJadeSearchResultsUrl(hitUrl)
                      ? hitUrl
                      : `https://jade.io/article/${jadeArticleId}`);
                  if (!canonicalCitation) {
                    if (isRealCaseOrStatutoryCitation(hitParallelMnc)) {
                      canonicalCitation = hitParallelMnc;
                    } else if (isRealCaseOrStatutoryCitation(hitReported)) {
                      canonicalCitation = hitReported;
                    }
                  }
                } else if (hitParallelMnc) {
                  const parallelVal = await auslawClient.validateCitation(hitParallelMnc, true);
                  const pData = parallelVal.data;
                  const pUrl = coerceTrimmedString(
                    pData?.canonical_url || pData?.public_mnc_url || pData?.url
                  );
                  const pMatches = doesCandidateMatchTargetAuthority(
                    { citation: hitParallelMnc, caseName: cleanLookupCaseName || target.caseName },
                    {
                      url: pUrl || undefined,
                      caseName:
                        coerceTrimmedString(pData?.case_name || pData?.caseName) || undefined,
                      court: pData?.court as AuthorityCandidateMetadata['court'],
                    }
                  );
                  if (parallelVal.ok && pMatches && pUrl && !isJadeSearchResultsUrl(pUrl)) {
                    isVerified = true;
                    verifiedUrl = verifiedUrl || pUrl;
                    if (!canonicalCitation && isRealCaseOrStatutoryCitation(hitParallelMnc)) {
                      canonicalCitation = hitParallelMnc;
                    }
                    if (!jadeArticleId) {
                      const pArtId = pData?.jade_article_id ?? pData?.article_id;
                      if (pArtId !== undefined && pArtId !== null && String(pArtId).trim()) {
                        jadeArticleId = String(pArtId);
                      }
                    }
                  }
                } else if (hitUrl && !isJadeSearchResultsUrl(hitUrl)) {
                  isVerified = true;
                  verifiedUrl = verifiedUrl || hitUrl;
                  if (!canonicalCitation) {
                    if (isRealCaseOrStatutoryCitation(hitReported)) {
                      canonicalCitation = hitReported;
                    }
                  }
                }

                if (!court) {
                  const normHitCourt = normalizeCandidateCourtString(matchedHit.court);
                  if (normHitCourt) court = normHitCourt;
                }
                if (!resolvedCaseName) {
                  const candidateName =
                    coerceTrimmedString(matchedHit.case_name || matchedHit.caseName || matchedHit.title) ||
                    undefined;
                  if (
                    candidateName &&
                    doesCandidateMatchTargetAuthority(cleanLookupTarget, { caseName: candidateName })
                  ) {
                    resolvedCaseName = candidateName;
                  }
                }
              }
            }
          }

          // Tertiary check: `${cleanCaseName} ${citation}` via jade_only=true when citation alone failed
          if (!isVerified && cleanLookupCaseName) {
            const tertiaryQuery =
              isLiteralUnverified || isBareYearCit
                ? [cleanLookupCaseName, bareYearMatch?.[1]].filter(Boolean).join(' ').trim()
                : `${cleanLookupCaseName} ${target.citation}`;
            if (tertiaryQuery) {
              const nameCitRes = await auslawClient.validateCitation(tertiaryQuery, true);
              const nameCitOutcome = extractValOutcome(nameCitRes, true);
              if (nameCitOutcome.verified) {
                isVerified = true;
                verifiedUrl = verifiedUrl || nameCitOutcome.url;
                jadeArticleId = jadeArticleId || nameCitOutcome.articleId;
                court = court || nameCitOutcome.courtStr;
                canonicalCitation = canonicalCitation || nameCitOutcome.canonicalCitation;
                resolvedCaseName = resolvedCaseName || nameCitOutcome.caseName;
                treatmentSignals.push(
                  nameCitOutcome.d?.treatment,
                  nameCitOutcome.d?.authority_currency
                );
                validatedNameAndJadeUrl = Boolean(
                  nameCitOutcome.caseName && verifiedUrl && /jade\.io/i.test(verifiedUrl)
                );
              }
            }
          }

          // Step 4: Bounded wrong-page reported citation recovery via `${cleanLookupCaseName} ${year}`
          const reportedTargetMatch = target.citation.match(TARGET_REPORTED_CITATION_REGEX);
          const targetReportedYear = reportedTargetMatch
            ? reportedTargetMatch[1] || reportedTargetMatch[2]
            : undefined;
          if (!isVerified && reportedTargetMatch && cleanLookupCaseName && targetReportedYear) {
            const recoveryQuery = `${cleanLookupCaseName} ${targetReportedYear}`.trim();
            const recValRes = await auslawClient.validateCitation(recoveryQuery, true);
            const recValOutcome = extractValOutcome(recValRes, true, {
              allowReportedPageCorrection: true,
            });
            if (recValOutcome.verified && recValOutcome.canonicalCitation) {
              isVerified = true;
              citationCorrected = true;
              verifiedUrl = verifiedUrl || recValOutcome.url;
              jadeArticleId = jadeArticleId || recValOutcome.articleId;
              court = court || recValOutcome.courtStr;
              canonicalCitation = recValOutcome.canonicalCitation;
              resolvedCaseName = resolvedCaseName || recValOutcome.caseName;
              treatmentSignals.push(
                recValOutcome.d?.treatment,
                recValOutcome.d?.authority_currency
              );
              validatedNameAndJadeUrl = Boolean(
                recValOutcome.caseName && verifiedUrl && /jade\.io/i.test(verifiedUrl)
              );
            }

            if (!isVerified) {
              const recSearchRes = await auslawClient.searchCitation(recoveryQuery);
              if (recSearchRes.ok && recSearchRes.data) {
                const sData = recSearchRes.data as Record<string, unknown>;
                const resultsArr = Array.isArray(sData.results) ? sData.results : [];
                const matchedHit = resultsArr.find((item) => {
                  if (!item || typeof item !== 'object') return false;
                  const rec = item as Record<string, unknown>;
                  const recArticleId = rec.article_id ?? rec.jade_article_id;
                  const recParallelMnc = coerceTrimmedString(
                    rec.neutralCitation || rec.neutral_citation || rec.mnc
                  );
                  const recReported = coerceTrimmedString(
                    rec.reported_citation || rec.reportedCitation
                  );
                  const recCit = coerceTrimmedString(rec.citation || rec.normalized);
                  const hasCanonical =
                    isRealCaseOrStatutoryCitation(recReported) ||
                    isRealCaseOrStatutoryCitation(recParallelMnc) ||
                    isRealCaseOrStatutoryCitation(recCit);
                  if (!hasCanonical) return false;
                  const hasRecoveryAnchor =
                    (recArticleId !== undefined &&
                      recArticleId !== null &&
                      String(recArticleId).trim() !== '') ||
                    Boolean(recParallelMnc);
                  const hitUrl =
                    coerceTrimmedString(rec.canonical_url || rec.public_mnc_url || rec.url) ||
                    undefined;
                  return doesCandidateMatchTargetAuthority(
                    cleanLookupTarget,
                    {
                      url:
                        hasRecoveryAnchor && hitUrl && isJadeSearchResultsUrl(hitUrl)
                          ? undefined
                          : hitUrl,
                      caseName: coerceTrimmedString(rec.case_name || rec.caseName) || undefined,
                      title: coerceTrimmedString(rec.title) || undefined,
                      court: rec.court as AuthorityCandidateMetadata['court'],
                      reportedCitation: recReported || undefined,
                      neutralCitation: recParallelMnc || undefined,
                      citation: recCit || undefined,
                      year: rec.year as string | number | undefined,
                    },
                    { allowReportedPageCorrection: true }
                  );
                }) as Record<string, unknown> | undefined;

                if (matchedHit) {
                  const hitArticleId = matchedHit.article_id ?? matchedHit.jade_article_id;
                  const hitParallelMnc = coerceTrimmedString(
                    matchedHit.neutralCitation || matchedHit.neutral_citation || matchedHit.mnc
                  );
                  const hitReported = coerceTrimmedString(
                    matchedHit.reported_citation || matchedHit.reportedCitation
                  );
                  const hitCit = coerceTrimmedString(matchedHit.citation || matchedHit.normalized);
                  const hitUrl = coerceTrimmedString(
                    matchedHit.canonical_url || matchedHit.public_mnc_url || matchedHit.url
                  );
                  const recoveredCanonical = isRealCaseOrStatutoryCitation(hitReported)
                    ? hitReported
                    : isRealCaseOrStatutoryCitation(hitParallelMnc)
                      ? hitParallelMnc
                      : isRealCaseOrStatutoryCitation(hitCit)
                        ? hitCit
                        : undefined;

                  if (recoveredCanonical) {
                    if (
                      hitArticleId !== undefined &&
                      hitArticleId !== null &&
                      String(hitArticleId).trim()
                    ) {
                      isVerified = true;
                      citationCorrected = true;
                      canonicalCitation = recoveredCanonical;
                      if (!jadeArticleId) jadeArticleId = String(hitArticleId);
                      verifiedUrl =
                        verifiedUrl ||
                        (hitUrl && !isJadeSearchResultsUrl(hitUrl)
                          ? hitUrl
                          : `https://jade.io/article/${jadeArticleId}`);
                    } else if (hitParallelMnc) {
                      const parallelVal = await auslawClient.validateCitation(hitParallelMnc, true);
                      const pData = parallelVal.data;
                      const pUrl = coerceTrimmedString(
                        pData?.canonical_url || pData?.public_mnc_url || pData?.url
                      );
                      const pMatches = doesCandidateMatchTargetAuthority(
                        {
                          citation: hitParallelMnc,
                          caseName: cleanLookupCaseName || target.caseName,
                        },
                        {
                          url: pUrl || undefined,
                          caseName:
                            coerceTrimmedString(pData?.case_name || pData?.caseName) || undefined,
                          court: pData?.court as AuthorityCandidateMetadata['court'],
                        }
                      );
                      if (parallelVal.ok && pMatches && pUrl && !isJadeSearchResultsUrl(pUrl)) {
                        isVerified = true;
                        citationCorrected = true;
                        canonicalCitation = recoveredCanonical;
                        verifiedUrl = verifiedUrl || pUrl;
                        if (!jadeArticleId) {
                          const pArtId = pData?.jade_article_id ?? pData?.article_id;
                          if (pArtId !== undefined && pArtId !== null && String(pArtId).trim()) {
                            jadeArticleId = String(pArtId);
                          }
                        }
                      }
                    } else if (hitUrl && !isJadeSearchResultsUrl(hitUrl)) {
                      isVerified = true;
                      citationCorrected = true;
                      canonicalCitation = recoveredCanonical;
                      verifiedUrl = verifiedUrl || hitUrl;
                    }

                    if (isVerified) {
                      if (!court) {
                        const normHitCourt = normalizeCandidateCourtString(matchedHit.court);
                        if (normHitCourt) court = normHitCourt;
                      }
                      if (!resolvedCaseName) {
                        const candidateName =
                          coerceTrimmedString(
                            matchedHit.case_name || matchedHit.caseName || matchedHit.title
                          ) || undefined;
                        if (candidateName) {
                          resolvedCaseName = candidateName;
                        }
                      }
                    }
                  }
                }
              }
            }
          }

          let pinpointExcerpt: string | undefined;
          let jadeDoctrinalText: string | undefined;
          const pinpointNum = extractParagraphNumber(target.pinpoint);

          if (isVerified && jadeArticleId) {
            let shouldFetchJadeCase = false;
            if (
              !validatedNameAndJadeUrl ||
              Boolean(pinpointNum) ||
              target.pillar === 'causesOfAction' ||
              target.pillar === 'equitableInterests'
            ) {
              shouldFetchJadeCase = true;
            } else if (target.proposition) {
              const currentCount = jadePropositionCountByPillar.get(target.pillar) || 0;
              if (currentCount < 4) {
                jadePropositionCountByPillar.set(target.pillar, currentCount + 1);
                shouldFetchJadeCase = true;
              }
            }

            if (shouldFetchJadeCase) {
              const jadeRes = await auslawClient.getJadeCase(
                jadeArticleId,
                pinpointNum ? Math.max(1, pinpointNum - 1) : 1,
                pinpointNum ? 5 : 60
              );
              if (jadeRes.ok && jadeRes.data) {
                const jd = jadeRes.data;
                const jdUrl = coerceTrimmedString(
                  jd.canonical_url || jd.public_mnc_url || jd.url
                );
                const jdRaw = jd as unknown as Record<string, unknown>;
                const jdNeutral =
                  coerceTrimmedString(jd.mnc || jd.neutralCitation || jd.aglc4_citation) ||
                  undefined;
                const jdReported =
                  coerceTrimmedString(jdRaw.reported_citation || jdRaw.reportedCitation) ||
                  undefined;
                const jdYear = jdRaw.year as string | number | undefined;
                const jdHasCitationOrYear = Boolean(
                  jdNeutral ||
                    jdReported ||
                    (jdYear !== undefined && jdYear !== null && jdYear !== '')
                );
                const jdMatches = doesCandidateMatchTargetAuthority(
                  cleanLookupTarget,
                  {
                    url: jdUrl || undefined,
                    caseName: jd.case_name,
                    court: jd.court,
                    neutralCitation: jdNeutral,
                    reportedCitation: jdReported,
                    year: jdYear,
                  },
                  citationCorrected && jdHasCitationOrYear
                    ? { allowReportedPageCorrection: true }
                    : undefined
                );
                if (!jdMatches) {
                  // Reject & quarantine if JADE case_name/court/URL fails strict authority match
                  isVerified = false;
                  citationCorrected = false;
                  verifiedUrl = undefined;
                  jadeArticleId = undefined;
                  pinpointExcerpt = undefined;
                  jadeDoctrinalText = undefined;
                  canonicalCitation = undefined;
                } else {
                  if (jdUrl) {
                    verifiedUrl = jdUrl;
                  } else if (!verifiedUrl) {
                    verifiedUrl = `https://jade.io/article/${jadeArticleId}`;
                  }
                  const normalizedJdCourt = normalizeCandidateCourtString(jd.court);
                  if (normalizedJdCourt) court = normalizedJdCourt;
                  if (!canonicalCitation) {
                    const jdCit = coerceTrimmedString(
                      jd.mnc || jd.neutralCitation || jd.aglc4_citation
                    );
                    if (isRealCaseOrStatutoryCitation(jdCit)) {
                      canonicalCitation = jdCit;
                    }
                  }
                  if (typeof jd.authority_currency === 'string') {
                    treatmentSignals.push(jd.authority_currency);
                  }
                  const catchwordsStr = Array.isArray(jd.catchwords)
                    ? jd.catchwords.map((c) => coerceTrimmedString(c)).filter(Boolean).join(' ')
                    : coerceTrimmedString(jd.catchwords);
                  const openingParas: string[] = [];
                  if (Array.isArray(jd.paragraphs)) {
                    for (const rawP of jd.paragraphs) {
                      const pText =
                        typeof rawP === 'string'
                          ? rawP
                          : rawP && typeof rawP === 'object' && typeof rawP.text === 'string'
                            ? rawP.text
                            : '';
                      const trimmedP = pText.replace(/\s+/g, ' ').trim();
                      if (!trimmedP || BOILERPLATE_PARAGRAPH_PATTERNS.some((pat) => pat.test(trimmedP))) {
                        continue;
                      }
                      if (trimmedP.length < 35 && !/[.!?]$/.test(trimmedP)) continue;
                      openingParas.push(trimmedP);
                      if (openingParas.length >= 5) break;
                    }
                  }
                  const summaryStr = coerceTrimmedString((jd as unknown as Record<string, unknown>).summary);
                  const combinedDoctrinal = [catchwordsStr, summaryStr, ...openingParas]
                    .filter(Boolean)
                    .join(' ')
                    .trim();
                  if (combinedDoctrinal) {
                    jadeDoctrinalText = combinedDoctrinal;
                  }

                  if (Array.isArray(jd.paragraphs) && jd.paragraphs.length > 0) {
                    const partyTokenSet = new Set(
                      extractDistinctivePartyTokens(cleanLookupCaseName || target.caseName).map((t) =>
                        t.toLowerCase()
                      )
                    );
                    const doctrineTerms = coerceTrimmedString(target.proposition)
                      .toLowerCase()
                      .replace(/[^a-z0-9\s]/g, ' ')
                      .split(/\s+/)
                      .filter(
                        (tok) =>
                          tok.length >= 4 &&
                          !partyTokenSet.has(tok) &&
                          !GENERIC_PARTY_TOKENS.has(tok) &&
                          !['must', 'establish', 'where', 'with', 'that', 'this', 'from', 'into', 'under'].includes(tok)
                      );
                    const keyTerms = [
                      ...doctrineTerms.slice(0, 12),
                      ...(target.pinpoint ? [target.pinpoint] : []),
                    ];
                    const selected = selectSubstantiveParagraph(jd.paragraphs, keyTerms);
                    if (selected) {
                      pinpointExcerpt = selected.slice(0, 420);
                    }
                  }
                }
              }
            }
          }

          let perCaseTreatmentOverride: JudicialTreatment | undefined;
          if (isVerified) {
            citationsVerified += 1;

            // Fetch citing cases for judicial treatment signal using the true target caseName
            const citingLookupName = stripPlaceholderAndBareYear(
              cleanLookupCaseName || target.caseName || resolvedCaseName
            );
            if (citingLookupName) {
              const citingRes = await auslawClient.getCitingCases(citingLookupName, 12, 0);
              if (citingRes.ok && citingRes.data) {
                const list =
                  (Array.isArray(citingRes.data.results) ? citingRes.data.results : null) ||
                  (Array.isArray(citingRes.data.citing_cases) ? citingRes.data.citing_cases : []);
                const effectiveTargetCitation = canonicalCitation || target.citation;
                const targetCourtInfo = detectCourtFromCitation(effectiveTargetCitation, court);
                const targetRank =
                  targetCourtInfo.courtCode !== 'UNKNOWN'
                    ? computeAustralianBindingStatus({
                        citation: effectiveTargetCitation,
                        courtLevel: court,
                        targetJurisdiction,
                      }).hierarchyRank
                    : 99;

                let positiveCount = 0;
                let appliedCount = 0;
                const equalOrSuperiorNegative: JudicialTreatment[] = [];

                for (const item of list.slice(0, 12)) {
                  const rec = item as Record<string, unknown>;
                  const itemSignals = [
                    typeof rec.treatment === 'string' ? rec.treatment : undefined,
                    typeof rec.judicial_treatment === 'string' ? rec.judicial_treatment : undefined,
                    typeof rec.signal === 'string' ? rec.signal : undefined,
                    typeof rec.polarity === 'string' ? rec.polarity : undefined,
                    typeof rec.treatment_label === 'string' ? rec.treatment_label : undefined,
                  ].filter((s): s is string => Boolean(s));
                  if (itemSignals.length === 0) continue;

                  const itemTreatment = inferJudicialTreatment(itemSignals);
                  const citingCit = coerceTrimmedString(
                    rec.citation || rec.neutral_citation || rec.neutralCitation
                  );
                  const citingCourt = coerceTrimmedString(rec.court);
                  const citingInfo = detectCourtFromCitation(citingCit, citingCourt);
                  const citingRank =
                    citingInfo.courtCode !== 'UNKNOWN'
                      ? computeAustralianBindingStatus({
                          citation: citingCit,
                          courtLevel: citingCourt,
                          targetJurisdiction,
                        }).hierarchyRank
                      : 99;

                  const isStrictlyLowerCourt =
                    targetRank !== 99 && citingRank !== 99 && citingRank > targetRank;

                  if (itemTreatment === 'overruled' || itemTreatment === 'doubted') {
                    if (!isStrictlyLowerCourt) {
                      equalOrSuperiorNegative.push(itemTreatment);
                    }
                  } else if (itemTreatment === 'applied') {
                    positiveCount += 1;
                    appliedCount += 1;
                  } else if (itemTreatment === 'followed') {
                    positiveCount += 1;
                  }

                  if (!isStrictlyLowerCourt) {
                    treatmentSignals.push(...itemSignals);
                  }
                }

                if (equalOrSuperiorNegative.includes('overruled')) {
                  perCaseTreatmentOverride = 'overruled';
                } else if (equalOrSuperiorNegative.includes('doubted')) {
                  perCaseTreatmentOverride = 'doubted';
                } else if (positiveCount > 0 || list.length > 0) {
                  perCaseTreatmentOverride = appliedCount > 0 ? 'applied' : 'followed';
                }
              }
            }

            // Or fetch windowed paragraph excerpt directly if we have a pinpoint & verified URL
            if (!pinpointExcerpt && pinpointNum && verifiedUrl) {
              const exRes = await auslawClient.fetchExcerpt({
                url: verifiedUrl,
                paragraph: pinpointNum,
                window: 2,
              });
              if (exRes.ok && exRes.data) {
                const exText =
                  exRes.data.excerpt ||
                  exRes.data.text ||
                  (Array.isArray(exRes.data.paragraphs)
                    ? exRes.data.paragraphs
                        .map((p) => (typeof p === 'string' ? p : p?.text || ''))
                        .filter(Boolean)
                        .join(' ')
                    : '');
                if (exText.trim()) {
                  pinpointExcerpt = exText.trim().slice(0, 420);
                }
              }
            }
          }

          const inferredTreatment = inferJudicialTreatment(treatmentSignals);
          const resolvedTreatment: JudicialTreatment = isVerified
            ? perCaseTreatmentOverride ||
              (inferredTreatment === 'unverified' && verifiedUrl ? 'followed' : inferredTreatment)
            : 'unverified';

          const evidence: CitatorCheckEvidence = {
            citation: target.citation,
            canonicalCitation,
            ...(citationCorrected ? { citationCorrected: true } : {}),
            jadeDoctrinalText,
            citatorVerified: isVerified,
            judicialTreatment: resolvedTreatment,
            kind: 'case',
            verifiedUrl: verifiedUrl || undefined,
            jadeArticleId,
            pinpointExcerpt,
            court,
            caseName: resolvedCaseName,
          };
          citatorMap.set(citKey, evidence);
          const targetCitNorm = normalizeCitationKey(target.citation);
          if (targetCitNorm && !isPlaceholderOrBareYearCitation(target.citation) && !citatorMap.has(targetCitNorm)) {
            citatorMap.set(targetCitNorm, evidence);
          }
          if (canonicalCitation) {
            const canonNorm = normalizeCitationKey(canonicalCitation);
            if (canonNorm && !citatorMap.has(canonNorm)) {
              citatorMap.set(canonNorm, evidence);
            }
          }
        } catch {
          citatorMap.set(citKey, {
            citation: target.citation,
            citatorVerified: false,
            judicialTreatment: 'unverified',
          });
        }
    });

    // Statutory section verification across both statutoryOverlays[] and legislation[]
    // (passes as_at: asAtDate when provided, else current enacted lookup)
    const hasOverlays = Array.isArray(payload.statutoryOverlays) && payload.statutoryOverlays.length > 0;
    const hasLegislation = Array.isArray(payload.legislation) && payload.legislation.length > 0;
    if (hasOverlays || hasLegislation) {
      interface SectionVerifyTarget {
        act: string;
        schedule?: string;
        section: string;
        jurisdiction: string;
        overlayIndex?: number;
      }
      const sectionQueues: SectionVerifyTarget[][] = [];
      const seenSectionKeys = new Set<string>();

      const collectActSections = (
        actRaw: string,
        jurRaw: string | undefined,
        sectionsRaw: string[],
        overlayIndex?: number
      ) => {
        const ovJur = String(jurRaw || targetJurisdiction).toLowerCase();
        const parsedTarget = parseStatutoryAuthorityTarget(actRaw, undefined, ovJur);
        const scheduleMatch =
          parsedTarget?.schedule ||
          actRaw.match(/\b(?:Schedule|Sch)\.?\s*(\d+[A-Za-z]?)\b/i)?.[0]?.replace(/^Sch\.?\s*/i, 'Schedule ') ||
          sectionsRaw
            .map((s) => coerceTrimmedString(s).match(/\b(?:Schedule|Sch)\.?\s*(\d+[A-Za-z]?)\b/i)?.[1])
            .find(Boolean)
            ?.replace(/^(.+)$/, 'Schedule $1');
        // Keep mid-title parens before Act/Code/... YYYY; strip trailing commentary parens after YYYY
        const baseActRaw = (parsedTarget?.act || actRaw)
          .replace(/((?:Act|Code|Regulations?|Rules|Ordinance)\s+(?:1[5-9]|20)\d{2})\s+(?:\([^)]+\)\s*)+$/i, '$1')
          .replace(/\s*\((?:Cth|NSW|Vic|Qld|WA|SA|Tas|ACT|NT)\)\s*$/i, '')
          .replace(/\s*,?\s*\b(?:Schedule|Sch)\.?\s*\d+[A-Za-z]?\b/i, '')
          .trim();
        const cleanAct = baseActRaw;
        const effectiveJur = (parsedTarget?.jurisdiction || ovJur).toLowerCase();
        if (!cleanAct) return;

        const queue: SectionVerifyTarget[] = [];
        for (const rawSec of sectionsRaw) {
          const cleanSec = coerceTrimmedString(rawSec)
            .replace(/^(?:ss?|sections?|regs?|regulations?|cls?|clauses?)\.?\s+/i, '')
            .trim();
          if (!cleanSec) continue;
          const dedupKey = `${cleanAct.toLowerCase()}|${(scheduleMatch || '').toLowerCase()}|${cleanSec.toLowerCase()}|${effectiveJur}`;
          if (seenSectionKeys.has(dedupKey)) continue;
          seenSectionKeys.add(dedupKey);
          queue.push({
            act: cleanAct,
            ...(scheduleMatch ? { schedule: scheduleMatch } : {}),
            section: cleanSec,
            jurisdiction: effectiveJur,
            ...(overlayIndex !== undefined ? { overlayIndex } : {}),
          });
        }
        if (queue.length > 0) {
          sectionQueues.push(queue);
        }
      };

      (payload.statutoryOverlays || []).forEach((ov, idx) => {
        if (ov.act && Array.isArray(ov.sections) && ov.sections.length > 0) {
          collectActSections(ov.act, ov.jurisdiction, ov.sections, idx);
        }
      });
      for (const leg of payload.legislation || []) {
        if (leg.act && Array.isArray(leg.sections) && leg.sections.length > 0) {
          collectActSections(leg.act, undefined, leg.sections);
        }
      }

      // Round-robin across all statutoryOverlays[] and legislation[] up to 24 sections
      const sectionTargets: SectionVerifyTarget[] = [];
      let queueRound = 0;
      while (sectionTargets.length < 24) {
        let addedInRound = false;
        for (const q of sectionQueues) {
          if (queueRound < q.length) {
            sectionTargets.push(q[queueRound]);
            addedInRound = true;
            if (sectionTargets.length >= 24) break;
          }
        }
        if (!addedInRound) break;
        queueRound += 1;
      }

      const verifiedOverlayIndices = new Set<number>();
      await runWithConcurrency(sectionTargets, 6, async (secTarget) => {
        try {
          let found = false;
          const secRes = await auslawClient.getLegislationSection({
            act: secTarget.act,
            section: secTarget.section,
            ...(secTarget.schedule ? { schedule: secTarget.schedule } : {}),
            jurisdiction: secTarget.jurisdiction,
            ...(asAtDate ? { as_at: asAtDate } : {}),
          });
          if (
            secRes.ok &&
            secRes.data &&
            secRes.data.found !== false &&
            Boolean(secRes.data.text || secRes.data.excerpt)
          ) {
            found = true;
          } else if (/^(?:pt|div|sch|schedule|part|division)?\s*\d+[A-Za-z0-9().-]*$/i.test(secTarget.section)) {
            const docType = /\b(regulations?|rules)\b/i.test(secTarget.act) ? 'regulation' : 'act';
            const extRes = await auslawClient.extractSections({
              jurisdiction: secTarget.jurisdiction,
              title: secTarget.act,
              ...(asAtDate ? { as_at: asAtDate } : {}),
              ...(secTarget.schedule ? { schedule: secTarget.schedule } : {}),
              sections: [secTarget.section],
              document_type: docType,
            });
            found = Boolean(
              extRes.ok &&
                extRes.data &&
                Array.isArray(extRes.data.sections) &&
                extRes.data.sections.some((s) => s.found !== false && Boolean(s.text))
            );
          }

          if (found) {
            sectionsVerifiedAsAt += 1;
            if (secTarget.overlayIndex !== undefined) {
              verifiedOverlayIndices.add(secTarget.overlayIndex);
            }
          }
        } catch {
          // Leave section unverified on error
        }
      });

      if (hasOverlays) {
        payload.statutoryOverlays = (payload.statutoryOverlays || []).map((ov, idx) => ({
          ...ov,
          ...(asAtDate ? { asAtDate } : {}),
          asAtVerified: verifiedOverlayIndices.has(idx),
        }));
      }
    }
  }

  const enriched = quarantineAndEnrichDiscoveryPayload({
    payload,
    targetJurisdiction,
    resolvedCitations,
    sources,
    citatorEvidenceMap: citatorMap,
  });

  const adapterStatus: AuslawAdapterRunStatus = {
    enabled: Boolean(auslawClient),
    requestedExplicitly,
    reachable: auslawReachable,
    baseUrl: auslawClient?.baseUrl,
    casesFound: casesFoundFromRetrieval,
    citationsChecked,
    citationsVerified,
    citationsQuarantined: enriched.quarantinedCount,
    sectionsVerifiedAsAt,
  };

  return {
    payload: {
      ...enriched.payload,
      auslawAdapterStatus: adapterStatus,
    },
    adapterStatus,
  };
}
