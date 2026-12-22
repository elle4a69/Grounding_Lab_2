import type { ResolvedCitationRecord } from '../types/search.ts';

export type Aglc4CitationKind = 'neutral_case' | 'reported_case' | 'legislation';

export interface ParsedAglc4Citation {
  kind: Aglc4CitationKind;
  raw: string;
  normalized: string;
  startIndex: number;
  endIndex: number;
  year?: string;
  courtOrSeries?: string;
  numberOrPage?: string;
  statuteTitle?: string;
  jurisdiction?: string;
  pinpoint?: string;
  precedingCaseHint?: string;
}

export interface CitationSourceCandidate {
  index: number;
  title: string;
  domain: string;
  uri: string;
}

/**
 * Authoritative Australian, UK, and NZ legal portals & official court/legislation domains.
 */
export const COURT_TO_OFFICIAL_DOMAINS: Record<string, string[]> = {
  // Australian Neutral & Federal
  HCA: ['hcourt.gov.au', 'eresources.hcourt.gov.au', 'jade.io'],
  FCA: ['fedcourt.gov.au', 'judgments.fedcourt.gov.au', 'jade.io'],
  FCAFC: ['fedcourt.gov.au', 'judgments.fedcourt.gov.au', 'jade.io'],
  FCCA: ['fcfcoa.gov.au', 'jade.io'],
  FamCA: ['fcfcoa.gov.au', 'jade.io'],
  FamCAFC: ['fcfcoa.gov.au', 'jade.io'],
  FedCFamC1A: ['fcfcoa.gov.au', 'jade.io'],
  FedCFamC1F: ['fcfcoa.gov.au', 'jade.io'],
  FedCFamC2G: ['fcfcoa.gov.au', 'jade.io'],
  AATA: ['aat.gov.au', 'art.gov.au', 'jade.io'],
  ARTA: ['art.gov.au', 'jade.io'],
  FWCFB: ['fwc.gov.au', 'jade.io'],
  FWC: ['fwc.gov.au', 'jade.io'],

  // State & Territory Neutral
  NSWCA: ['caselaw.nsw.gov.au', 'supremecourt.nsw.gov.au', 'jade.io'],
  NSWCCA: ['caselaw.nsw.gov.au', 'supremecourt.nsw.gov.au', 'jade.io'],
  NSWSC: ['caselaw.nsw.gov.au', 'supremecourt.nsw.gov.au', 'jade.io'],
  NSWLEC: ['caselaw.nsw.gov.au', 'lec.nsw.gov.au', 'jade.io'],
  NSWDC: ['caselaw.nsw.gov.au', 'jade.io'],
  NSWCATAP: ['caselaw.nsw.gov.au', 'jade.io'],
  VSCA: ['supremecourt.vic.gov.au', 'jade.io'],
  VSC: ['supremecourt.vic.gov.au', 'jade.io'],
  VCC: ['countycourt.vic.gov.au', 'jade.io'],
  VCAT: ['vcat.vic.gov.au', 'jade.io'],
  QCA: ['sclqld.org.au', 'courts.qld.gov.au', 'jade.io'],
  QSC: ['sclqld.org.au', 'courts.qld.gov.au', 'jade.io'],
  QDC: ['sclqld.org.au', 'courts.qld.gov.au', 'jade.io'],
  QCAT: ['sclqld.org.au', 'courts.qld.gov.au', 'jade.io'],
  WASCA: ['ecourts.justice.wa.gov.au', 'supremecourt.wa.gov.au', 'jade.io'],
  WASC: ['ecourts.justice.wa.gov.au', 'supremecourt.wa.gov.au', 'jade.io'],
  WADC: ['ecourts.justice.wa.gov.au', 'jade.io'],
  SASCA: ['courts.sa.gov.au', 'jade.io'],
  SASCFC: ['courts.sa.gov.au', 'jade.io'],
  SASC: ['courts.sa.gov.au', 'jade.io'],
  SADC: ['courts.sa.gov.au', 'jade.io'],
  TASFC: ['supremecourt.tas.gov.au', 'jade.io'],
  TASCCA: ['supremecourt.tas.gov.au', 'jade.io'],
  TASSC: ['supremecourt.tas.gov.au', 'jade.io'],
  ACTCA: ['courts.act.gov.au', 'jade.io'],
  ACTSC: ['courts.act.gov.au', 'jade.io'],
  NTCA: ['supremecourt.nt.gov.au', 'jade.io'],
  NTCCA: ['supremecourt.nt.gov.au', 'jade.io'],
  NTSC: ['supremecourt.nt.gov.au', 'jade.io'],

  // Australian Reported & Specialist Series
  CLR: ['hcourt.gov.au', 'eresources.hcourt.gov.au', 'jade.io'],
  ALJR: ['hcourt.gov.au', 'eresources.hcourt.gov.au', 'jade.io'],
  ALR: ['hcourt.gov.au', 'fedcourt.gov.au', 'jade.io'],
  FCR: ['fedcourt.gov.au', 'judgments.fedcourt.gov.au', 'jade.io'],
  FLR: ['fedcourt.gov.au', 'caselaw.nsw.gov.au', 'jade.io'],
  NSWLR: ['caselaw.nsw.gov.au', 'supremecourt.nsw.gov.au', 'jade.io'],
  'SR (NSW)': ['caselaw.nsw.gov.au', 'supremecourt.nsw.gov.au', 'jade.io'],
  VR: ['supremecourt.vic.gov.au', 'jade.io'],
  VLR: ['supremecourt.vic.gov.au', 'jade.io'],
  'Qd R': ['sclqld.org.au', 'courts.qld.gov.au', 'jade.io'],
  SASR: ['courts.sa.gov.au', 'jade.io'],
  WAR: ['ecourts.justice.wa.gov.au', 'supremecourt.wa.gov.au', 'jade.io'],
  'Tas R': ['supremecourt.tas.gov.au', 'jade.io'],
  BPR: ['caselaw.nsw.gov.au', 'jade.io'],
  'ACS R': ['fedcourt.gov.au', 'caselaw.nsw.gov.au', 'jade.io'],
  ACSR: ['fedcourt.gov.au', 'caselaw.nsw.gov.au', 'jade.io'],
  ATPR: ['fedcourt.gov.au', 'jade.io'],
  IR: ['fwc.gov.au', 'fedcourt.gov.au', 'jade.io'],
  'Aust Torts Reports': ['hcourt.gov.au', 'caselaw.nsw.gov.au', 'jade.io'],

  // UK & Historical Equity/Common Law Series & Neutral Citations
  UKSC: ['supremecourt.uk', 'caselaw.nationalarchives.gov.uk', 'bailii.org', 'jade.io'],
  UKHL: ['bailii.org', 'caselaw.nationalarchives.gov.uk', 'supremecourt.uk', 'jade.io'],
  UKPC: ['bailii.org', 'caselaw.nationalarchives.gov.uk', 'jade.io'],
  EWCA: ['caselaw.nationalarchives.gov.uk', 'bailii.org', 'jade.io'],
  EWHC: ['caselaw.nationalarchives.gov.uk', 'bailii.org', 'jade.io'],
  ER: ['bailii.org', 'caselaw.nationalarchives.gov.uk', 'jade.io'],
  'LR Ch App': ['bailii.org', 'caselaw.nationalarchives.gov.uk', 'jade.io'],
  'LR Eq': ['bailii.org', 'caselaw.nationalarchives.gov.uk', 'jade.io'],
  'LR HL': ['bailii.org', 'caselaw.nationalarchives.gov.uk', 'jade.io'],
  'App Cas': ['bailii.org', 'caselaw.nationalarchives.gov.uk', 'jade.io'],
  AC: ['bailii.org', 'caselaw.nationalarchives.gov.uk', 'supremecourt.uk', 'jade.io'],
  Ch: ['bailii.org', 'caselaw.nationalarchives.gov.uk', 'jade.io'],
  'Ch D': ['bailii.org', 'caselaw.nationalarchives.gov.uk', 'jade.io'],
  KB: ['bailii.org', 'caselaw.nationalarchives.gov.uk', 'jade.io'],
  QB: ['bailii.org', 'caselaw.nationalarchives.gov.uk', 'jade.io'],
  WLR: ['bailii.org', 'caselaw.nationalarchives.gov.uk', 'supremecourt.uk', 'jade.io'],
  'All ER': ['bailii.org', 'caselaw.nationalarchives.gov.uk', 'jade.io'],

  // New Zealand
  NZSC: ['nzlii.org', 'jade.io'],
  NZCA: ['nzlii.org', 'jade.io'],
  NZHC: ['nzlii.org', 'jade.io'],
  NZLR: ['nzlii.org', 'jade.io'],
};

export const JURISDICTION_TO_LEGISLATION_DOMAINS: Record<string, string[]> = {
  Cth: ['legislation.gov.au', 'classic.austlii.edu.au'],
  NSW: ['legislation.nsw.gov.au'],
  Vic: ['legislation.vic.gov.au'],
  Qld: ['legislation.qld.gov.au'],
  WA: ['legislation.wa.gov.au'],
  SA: ['legislation.sa.gov.au'],
  Tas: ['legislation.tas.gov.au'],
  ACT: ['legislation.act.gov.au'],
  NT: ['legislation.nt.gov.au'],
};

export const ALL_OFFICIAL_LEGAL_DOMAINS = [
  'legislation.gov.au',
  'legislation.nsw.gov.au',
  'legislation.vic.gov.au',
  'legislation.qld.gov.au',
  'legislation.wa.gov.au',
  'legislation.sa.gov.au',
  'legislation.tas.gov.au',
  'legislation.act.gov.au',
  'legislation.nt.gov.au',
  'hcourt.gov.au',
  'eresources.hcourt.gov.au',
  'fedcourt.gov.au',
  'judgments.fedcourt.gov.au',
  'fcfcoa.gov.au',
  'caselaw.nsw.gov.au',
  'supremecourt.nsw.gov.au',
  'supremecourt.vic.gov.au',
  'sclqld.org.au',
  'courts.qld.gov.au',
  'ecourts.justice.wa.gov.au',
  'supremecourt.wa.gov.au',
  'courts.sa.gov.au',
  'supremecourt.tas.gov.au',
  'courts.act.gov.au',
  'supremecourt.nt.gov.au',
  'fwc.gov.au',
  'aat.gov.au',
  'art.gov.au',
  'jade.io',
  'barnet.com.au',
  // Official UK & NZ legal portals for historical common law & equity
  'bailii.org',
  'supremecourt.uk',
  'caselaw.nationalarchives.gov.uk',
  'nzlii.org',
];

// Strictly linear-time O(N) patterns — NO nested quantifiers (zero ReDoS risk).
const NEUTRAL_CASE_REGEX =
  /\[((?:1[5-9]|20)\d{2})\]\s+(HCA|FCAFC|FCA|FamCAFC|FamCA|FedCFamC1A|FedCFamC1F|FedCFamC2G|FCCA|AATA|ARTA|FWCFB|FWC|NSWCA|NSWCCA|NSWSC|NSWLEC|NSWDC|NSWCATAP|VSCA|VSC|VCC|VCAT|QCA|QSC|QDC|QCAT|WASCA|WASC|WADC|SASCA|SASCFC|SASC|SADC|TASFC|TASCCA|TASSC|ACTCA|ACTSC|NTCA|NTCCA|NTSC|UKSC|UKHL|UKPC|EWCA\s+Civ|EWCA\s+Crim|EWCA|EWHC|NZSC|NZCA|NZHC)\s+(\d{1,5})(?:\s*,?\s*\[\d{1,5}(?:[–-]\d{1,5})?\])?/g;

const REPORTED_SERIES_ALT = [
  'Aust Torts Reports',
  'LR Ch App',
  'SR \\(NSW\\)',
  'App Cas',
  'All ER',
  'LR Eq',
  'LR HL',
  'ACS R',
  'Tas R',
  'NSWLR',
  'Qd R',
  'Ch D',
  'ALJR',
  'SASR',
  'ACSR',
  'ATPR',
  'NZLR',
  'CLR',
  'ALR',
  'FCR',
  'FLR',
  'VLR',
  'WAR',
  'BPR',
  'WLR',
  'VR',
  'AC',
  'Ch',
  'KB',
  'QB',
  'ER',
  'IR',
].join('|');

// Linear-time reported case regex supporting pre-1800 (1500-2099) historical common-law & equity series.
const REPORTED_CASE_REGEX = new RegExp(
  `(?:\\(((?:1[5-9]|20)\\d{2})\\)|\\[((?:1[5-9]|20)\\d{2})\\])\\s+(?:(\\d{1,4})\\s+)?(${REPORTED_SERIES_ALT})\\s+(\\d{1,5})(?:\\s*,\\s*\\d{1,5}(?:[–-]\\d{1,5})?)?`,
  'g'
);

// Linear-time legislation regex: bounded word repetitions without nested quantifiers.
// Supports compound schedule + section/part/division pinpoints and Australian Consumer Law short-form pinpoints.
const LEGISLATION_PINPOINT_FIRST =
  '(?:Schedule|Sch|Part|Pt|Division|Div|Subdivision|Subdiv|Chapter|Ch|Regulation|Reg|Rule|Clause|Cl|ss?|regs?|cls?|pts?|divs?)\\.?\\s+[0-9A-Za-z().\\u2013-]{1,24}';
const LEGISLATION_PINPOINT_CONT =
  '(?:,?\\s+(?:Schedule|Sch|Part|Pt|Division|Div|Subdivision|Subdiv|Chapter|Ch|Regulation|Reg|Rule|Clause|Cl|ss?|regs?|cls?|pts?|divs?)\\.?\\s+[0-9A-Za-z().\\u2013-]{1,24}|,\\s+[0-9]{1,5}[A-Za-z0-9().\\u2013-]{0,16}){0,5}';
const LEGISLATION_REGEX = new RegExp(
  `\\b([A-Z][A-Za-z0-9'&-]{0,30}(?:\\s+(?:of|and|the|for|in|on|to|with|by|at|or|as|a|an|\\([A-Za-z0-9\\s'&-]{1,45}\\)|[A-Z][A-Za-z0-9'&-]{0,30})){0,12}\\s+(?:Act|Code|Regulations?|Rules|Ordinance)\\s+(?:1[5-9]|20)\\d{2})\\s*\\((Cth|NSW|Vic|Qld|WA|SA|Tas|ACT|NT)\\)(?:\\s+(${LEGISLATION_PINPOINT_FIRST}${LEGISLATION_PINPOINT_CONT}))?|\\b(Australian\\s+Consumer\\s+Law)(?:\\s*\\((Cth)\\))?\\s+(${LEGISLATION_PINPOINT_FIRST}${LEGISLATION_PINPOINT_CONT})`,
  'g'
);
const LEADING_STATUTE_PREFIX_REGEX =
  /^(?:Under|In|Per|See|Pursuant\s+to|Section\s+\d+[A-Za-z]?\s+of\s+the|Part\s+[A-Za-z0-9-]+\s+of\s+the|Division\s+[A-Za-z0-9-]+\s+of\s+the|Subdivision\s+[A-Za-z0-9-]+\s+of\s+the|Schedule\s+\d+[A-Za-z]?\s+of\s+the|The)\s+/i;

function stripUnbalancedTrailingParens(value: string): string {
  let out = value;
  let openCount = 0;
  let closeCount = 0;
  for (let i = 0; i < out.length; i++) {
    if (out[i] === '(') openCount++;
    else if (out[i] === ')') closeCount++;
  }
  while (out.endsWith(')') && closeCount > openCount) {
    out = out.slice(0, -1).trimEnd();
    closeCount--;
  }
  return out;
}

function stripLeadingStatutePrefixes(rawTitle: string): string {
  let title = rawTitle.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 6; i++) {
    const stripped = title.replace(LEADING_STATUTE_PREFIX_REGEX, '').trim();
    if (stripped === title) break;
    title = stripped;
  }
  return title;
}

function normalizeDomain(host: string): string {
  return host.toLowerCase().replace(/^www\./, '').trim();
}

export function isOfficialLegalDomain(domain: string): boolean {
  const norm = normalizeDomain(domain);
  return ALL_OFFICIAL_LEGAL_DOMAINS.some((d) => norm === d || norm.endsWith(`.${d}`));
}

export function isGovAuDomain(domain: string): boolean {
  const norm = normalizeDomain(domain);
  return norm.endsWith('.gov.au') || norm === 'gov.au' || norm.endsWith('.sclqld.org.au') || norm === 'sclqld.org.au';
}

export function isJadeDomain(domain: string): boolean {
  const norm = normalizeDomain(domain);
  return norm === 'jade.io' || norm.endsWith('.jade.io');
}

function extractPrecedingCaseHint(text: string, startIndex: number): string | undefined {
  const windowStart = Math.max(0, startIndex - 110);
  const before = text.slice(windowStart, startIndex).trim();
  // Linear-time match for "Party A v Party B" immediately before citation
  const vIdx = before.lastIndexOf(' v ');
  if (vIdx === -1) return undefined;
  const partyB = before.slice(vIdx + 3).replace(/[,;:\s]+$/, '').trim();
  if (!partyB || partyB.length > 60) return undefined;
  const leftSegment = before.slice(0, vIdx);
  // Find nearest sentence/clause boundary on the left
  const boundaryIdx = Math.max(
    leftSegment.lastIndexOf('. '),
    leftSegment.lastIndexOf('; '),
    leftSegment.lastIndexOf('\n'),
    leftSegment.lastIndexOf('('),
    leftSegment.lastIndexOf(':')
  );
  const partyA = (boundaryIdx >= 0 ? leftSegment.slice(boundaryIdx + 1) : leftSegment)
    .replace(/^[\s"'`*-]+/, '')
    .trim();
  if (!partyA || partyA.length > 60) return undefined;
  const candidate = `${partyA} v ${partyB}`.replace(/\s+/g, ' ').trim();
  return candidate.length >= 5 && candidate.length <= 120 ? candidate : undefined;
}

/**
 * Parses AGLC4 neutral cases, historical/equity/Australian reported cases, and legislation
 * from free text in strictly linear O(N) time without nested quantifiers or ReDoS risk.
 */
export function parseAglc4Citations(text: string): ParsedAglc4Citation[] {
  if (!text || !text.trim()) return [];
  const results: ParsedAglc4Citation[] = [];

  // 1. Neutral citations
  NEUTRAL_CASE_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NEUTRAL_CASE_REGEX.exec(text)) !== null) {
    const raw = match[0];
    const year = match[1];
    const courtRaw = match[2].replace(/\s+/g, ' ');
    const courtKey = courtRaw.startsWith('EWCA') ? 'EWCA' : courtRaw;
    const num = match[3];
    const pinpointMatch = raw.match(/\[(\d{1,5}(?:[–-]\d{1,5})?)\]$/);
    const normalized = `[${year}] ${courtRaw} ${num}`;
    results.push({
      kind: 'neutral_case',
      raw,
      normalized,
      startIndex: match.index,
      endIndex: match.index + raw.length,
      year,
      courtOrSeries: courtKey,
      numberOrPage: num,
      pinpoint: pinpointMatch ? `[${pinpointMatch[1]}]` : undefined,
      precedingCaseHint: extractPrecedingCaseHint(text, match.index),
    });
  }

  // 2. Reported citations (including historical common law, equity, and specialist Australian series)
  REPORTED_CASE_REGEX.lastIndex = 0;
  while ((match = REPORTED_CASE_REGEX.exec(text)) !== null) {
    const raw = match[0];
    const year = match[1] || match[2];
    const volume = match[3];
    const series = match[4];
    const page = match[5];
    const open = match[1] ? '(' : '[';
    const close = match[1] ? ')' : ']';
    const normalized = `${open}${year}${close}${volume ? ` ${volume}` : ''} ${series} ${page}`;
    results.push({
      kind: 'reported_case',
      raw,
      normalized,
      startIndex: match.index,
      endIndex: match.index + raw.length,
      year,
      courtOrSeries: series,
      numberOrPage: page,
      precedingCaseHint: extractPrecedingCaseHint(text, match.index),
    });
  }

  // 3. Legislation
  LEGISLATION_REGEX.lastIndex = 0;
  while ((match = LEGISLATION_REGEX.exec(text)) !== null) {
    const raw = stripUnbalancedTrailingParens(match[0].replace(/[.,;:]+$/, ''));
    const title = stripLeadingStatutePrefixes(match[1] || match[4] || '');
    const explicitJur = match[2] || match[5];
    const jur = explicitJur || 'Cth';
    const rawPinpoint = stripUnbalancedTrailingParens(
      (match[3] || match[6] || '').replace(/[.,;:]+$/, '').trim()
    );
    const pinpoint = rawPinpoint || undefined;
    const normalized = explicitJur
      ? `${title} (${explicitJur})${pinpoint ? ` ${pinpoint}` : ''}`
      : `${title}${pinpoint ? ` ${pinpoint}` : ''}`;
    results.push({
      kind: 'legislation',
      raw,
      normalized,
      startIndex: match.index,
      endIndex: match.index + raw.length,
      statuteTitle: title,
      jurisdiction: jur,
      pinpoint,
    });
  }

  // Sort by position and remove overlapping ranges (preferring longer matches)
  results.sort((a, b) => a.startIndex - b.startIndex || b.endIndex - a.endIndex);
  const nonOverlapping: ParsedAglc4Citation[] = [];
  for (const item of results) {
    const prev = nonOverlapping[nonOverlapping.length - 1];
    if (prev && item.startIndex < prev.endIndex) {
      continue;
    }
    nonOverlapping.push(item);
  }
  return nonOverlapping;
}

function tokenize(str: string): string[] {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['the', 'and', 'act', 'pty', 'ltd', 'inc', 'for', 'of'].includes(w));
}

function extractNeutralCitationsFromCandidate(
  text: string
): Array<{ year: string; court: string; num: string }> {
  const found: Array<{ year: string; court: string; num: string }> = [];
  const seen = new Set<string>();
  const add = (year: string, courtRaw: string, num: string) => {
    const y = year.toLowerCase();
    const cRaw = courtRaw.replace(/\s+/g, ' ').trim().toLowerCase();
    const c = cRaw.startsWith('ewca') ? 'ewca' : cRaw;
    const n = num.toLowerCase();
    const key = `${y}|${c}|${n}`;
    if (!seen.has(key)) {
      seen.add(key);
      found.push({ year: y, court: c, num: n });
    }
  };

  const bracketRe = new RegExp(NEUTRAL_CASE_REGEX.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = bracketRe.exec(text)) !== null) {
    add(m[1], m[2], m[3]);
  }

  const urlSlashRe =
    /\/((?:1[5-9]|20)\d{2})\/(HCA|FCAFC|FCA|FamCAFC|FamCA|FedCFamC1A|FedCFamC1F|FedCFamC2G|FCCA|AATA|ARTA|FWCFB|FWC|NSWCA|NSWCCA|NSWSC|NSWLEC|NSWDC|NSWCATAP|VSCA|VSC|VCC|VCAT|QCA|QSC|QDC|QCAT|WASCA|WASC|WADC|SASCA|SASCFC|SASC|SADC|TASFC|TASCCA|TASSC|ACTCA|ACTSC|NTCA|NTCCA|NTSC|UKSC|UKHL|UKPC|EWCA|EWHC|NZSC|NZCA|NZHC)\/(\d{1,5})(?:[/?#.]|$)/gi;
  while ((m = urlSlashRe.exec(text)) !== null) {
    add(m[1], m[2], m[3]);
  }

  const urlCourtFirstRe =
    /\/(HCA|FCAFC|FCA|FamCAFC|FamCA|FedCFamC1A|FedCFamC1F|FedCFamC2G|FCCA|AATA|ARTA|FWCFB|FWC|NSWCA|NSWCCA|NSWSC|NSWLEC|NSWDC|NSWCATAP|VSCA|VSC|VCC|VCAT|QCA|QSC|QDC|QCAT|WASCA|WASC|WADC|SASCA|SASCFC|SASC|SADC|TASFC|TASCCA|TASSC|ACTCA|ACTSC|NTCA|NTCCA|NTSC|UKSC|UKHL|UKPC|EWCA|EWHC|NZSC|NZCA|NZHC)\/((?:1[5-9]|20)\d{2})\/(\d{1,5})(?:[/?#.]|$)/gi;
  while ((m = urlCourtFirstRe.exec(text)) !== null) {
    add(m[2], m[1], m[3]);
  }

  return found;
}

function extractLegislationPinpointComponents(text: string): {
  schedule: string;
  part: string;
  section: string;
} {
  if (!text) return { schedule: '', part: '', section: '' };
  const schedMatch =
    text.match(/\b(?:schedule|sch)\.?\s*([0-9]+[a-z0-9.-]*)\b/i) ||
    text.match(/(?:\/|#)(?:schedule|sch)[._-]?([0-9]+[a-z0-9.-]*)(?:\.html?|[/?#&]|$)/i);
  const partMatch =
    text.match(/\b(?:part|pt)\.?\s+([0-9ivx]+[a-z0-9.-]*)\b/i) ||
    text.match(/(?:\/|#)(?:part|pt)[._-]([0-9ivx]+[a-z0-9.-]*)(?:\.html?|[/?#&]|$)/i);
  const secMatch =
    text.match(/\b(?:sections?|sect\.?|ss?\.?)\s+([0-9]+[a-z0-9.-]*)\b/i) ||
    text.match(/(?:\/|#)(?:sect?|s)[._-]([0-9]+[a-z0-9.-]*)(?:\.html?|[/?#&]|$)/i) ||
    text.match(/\/s([0-9]+[a-z0-9.-]*)\.html?(?:[?#]|$)/i);

  return {
    schedule: schedMatch ? schedMatch[1].toLowerCase().replace(/[.,;:]+$/, '') : '',
    part: partMatch ? partMatch[1].toLowerCase().replace(/[.,;:]+$/, '') : '',
    section: secMatch ? secMatch[1].toLowerCase().replace(/[.,;:]+$/, '') : '',
  };
}

function scoreSourceForCitation(
  citation: ParsedAglc4Citation,
  source: CitationSourceCandidate
): { score: number; reason: string } {
  const domain = normalizeDomain(source.domain || '');
  const rawHay = `${source.title || ''} ${source.uri || ''}`;
  const hay = rawHay.toLowerCase();
  const compactHay = hay.replace(/[^a-z0-9]/g, '');
  let score = 0;
  const reasons: string[] = [];

  if (citation.kind === 'neutral_case') {
    const year = (citation.year || '').toLowerCase();
    const court = (citation.courtOrSeries || '').toLowerCase();
    const num = (citation.numberOrPage || '').toLowerCase();

    const candidateNeutrals = extractNeutralCitationsFromCandidate(rawHay);
    const hasExactOrTupleMatch =
      hay.includes(`[${year}] ${court} ${num}`) ||
      hay.includes(`${year} ${court} ${num}`) ||
      compactHay.includes(`${year}${court}${num}`) ||
      (Boolean(year && court && num) &&
        hay.includes(year) &&
        hay.includes(court) &&
        new RegExp(`\\b${num}\\b`).test(hay)) ||
      candidateNeutrals.some((c) => c.year === year && c.court === court && c.num === num);

    if (
      candidateNeutrals.length > 0 &&
      !candidateNeutrals.some((c) => c.year === year && c.court === court && c.num === num)
    ) {
      return { score: 0, reason: 'conflicting neutral citation in source title/URL' };
    }

    if (hay.includes(`[${year}] ${court} ${num}`) || hay.includes(`${year} ${court} ${num}`)) {
      score += 100;
      reasons.push('exact neutral citation in source title/URL');
    } else if (hasExactOrTupleMatch) {
      score += 75;
      reasons.push('year+court+number match');
    }

    const expectedDomains = COURT_TO_OFFICIAL_DOMAINS[citation.courtOrSeries || ''] || [];
    if (expectedDomains.some((d) => domain === d || domain.endsWith(`.${d}`))) {
      score += 25;
      reasons.push(`official court/portal domain (${domain})`);
    } else if (isOfficialLegalDomain(domain)) {
      score += 12;
      reasons.push(`official legal domain (${domain})`);
    }

    if (citation.precedingCaseHint) {
      const hintTokens = tokenize(citation.precedingCaseHint);
      const overlap = hintTokens.filter((t) => hay.includes(t)).length;
      if (hintTokens.length > 0 && overlap >= Math.min(2, hintTokens.length)) {
        score += 35;
        reasons.push('case party name match');
      }
    }

    if (!hasExactOrTupleMatch) {
      score = Math.min(score, 40);
    }
  } else if (citation.kind === 'reported_case') {
    const year = (citation.year || '').toLowerCase();
    const series = (citation.courtOrSeries || '').toLowerCase();
    const page = (citation.numberOrPage || '').toLowerCase();

    const candidateNeutrals = extractNeutralCitationsFromCandidate(rawHay);
    if (
      candidateNeutrals.length > 0 &&
      citation.year &&
      !candidateNeutrals.some((c) => Math.abs(Number(c.year) - Number(citation.year)) <= 2)
    ) {
      return { score: 0, reason: 'conflicting judgment year in source title/URL' };
    }

    if (hay.includes(series) && new RegExp(`\\b${page}\\b`).test(hay) && hay.includes(year)) {
      score += 90;
      reasons.push('reported series+page+year match');
    } else if (hay.includes(series) && new RegExp(`\\b${page}\\b`).test(hay)) {
      score += 65;
      reasons.push('reported series+page match');
    }

    if (citation.precedingCaseHint) {
      const hintTokens = tokenize(citation.precedingCaseHint);
      const overlap = hintTokens.filter((t) => hay.includes(t)).length;
      if (hintTokens.length > 0 && overlap >= Math.min(2, hintTokens.length)) {
        score += 40;
        reasons.push('case party name match');
      } else if (
        hintTokens.length > 0 &&
        overlap === 0 &&
        /\s+v\.?\s+/i.test(source.title || '')
      ) {
        return { score: 0, reason: 'conflicting case party name in source title' };
      }
    }

    const expectedDomains = COURT_TO_OFFICIAL_DOMAINS[citation.courtOrSeries || ''] || [];
    if (expectedDomains.some((d) => domain === d || domain.endsWith(`.${d}`))) {
      score += 22;
      reasons.push(`official portal (${domain})`);
    } else if (isOfficialLegalDomain(domain)) {
      score += 15;
      reasons.push(`official legal domain (${domain})`);
    }
  } else if (citation.kind === 'legislation') {
    const citPin = extractLegislationPinpointComponents(citation.pinpoint || '');
    const srcPin = extractLegislationPinpointComponents(rawHay);
    const isActLevelSource = srcPin.schedule === '' && srcPin.part === '' && srcPin.section === '';

    if (!isActLevelSource) {
      if (srcPin.schedule !== '' && srcPin.schedule !== citPin.schedule) {
        return { score: 0, reason: 'conflicting legislation schedule in source' };
      }
      if (
        (srcPin.section !== '' && citPin.section !== '' && srcPin.section !== citPin.section) ||
        (srcPin.part !== '' && citPin.part !== '' && srcPin.part !== citPin.part)
      ) {
        return { score: 0, reason: 'conflicting legislation part/section in source' };
      }
      if (
        (citPin.part !== '' || citPin.section !== '') &&
        ((srcPin.schedule !== '' && citPin.schedule === '') ||
          (citPin.part !== '' && srcPin.part === '' && srcPin.section !== '' && citPin.section === ''))
      ) {
        return { score: 0, reason: 'conflicting legislation pinpoint scope in source' };
      }
    }

    const titleTokens = tokenize(citation.statuteTitle || '');
    const overlap = titleTokens.filter((t) => hay.includes(t)).length;
    const ratio = titleTokens.length > 0 ? overlap / titleTokens.length : 0;

    if (ratio >= 0.75) {
      score += 75;
      reasons.push('statute title match');
    } else if (ratio >= 0.5 && overlap >= 2) {
      score += 45;
      reasons.push('partial statute title match');
    }

    const jurDomains = JURISDICTION_TO_LEGISLATION_DOMAINS[citation.jurisdiction || ''] || [];
    if (jurDomains.some((d) => domain === d || domain.endsWith(`.${d}`))) {
      score += 30;
      reasons.push(`official ${citation.jurisdiction} legislation portal`);
    } else if (isGovAuDomain(domain)) {
      score += 15;
      reasons.push('official .gov.au domain');
    }
  }

  return { score, reason: reasons.join('; ') };
}

export type Aglc4ContextSource = CitationSourceCandidate & {
  filterStatus?: 'allowed' | 'blocked' | 'neutral';
  excerpt?: string;
};

export type Aglc4TextSegment =
  | { type: 'text'; text: string }
  | { type: 'citation'; citation: ResolvedCitationRecord };

export function isSafeHttpUrl(uri?: string | null): boolean {
  if (!uri || typeof uri !== 'string') return false;
  try {
    const parsed = new URL(uri.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function collectStringsFromUnknown(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed) out.push(trimmed);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectStringsFromUnknown(item, out);
    }
    return out;
  }
  if (value && typeof value === 'object') {
    for (const val of Object.values(value as Record<string, unknown>)) {
      collectStringsFromUnknown(val, out);
    }
  }
  return out;
}

function buildResolvedRecord(
  citation: ParsedAglc4Citation,
  sources: Aglc4ContextSource[],
  preferredSourceIndices?: number[]
): ResolvedCitationRecord {
  const preferredSet = new Set(preferredSourceIndices || []);
  let bestSource: Aglc4ContextSource | undefined;
  let bestScore = 0;
  let bestReason = '';

  for (const src of sources) {
    if (!src.uri || src.filterStatus === 'blocked' || !isSafeHttpUrl(src.uri)) continue;
    const { score: baseScore, reason } = scoreSourceForCitation(citation, src);
    const score = baseScore + (preferredSet.has(src.index) ? 10 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestSource = src;
      bestReason = reason;
    }
  }

  const resolved = Boolean(bestSource && bestScore >= 55);
  const domain = bestSource?.domain || '';

  return {
    kind: citation.kind,
    raw: citation.raw,
    normalized: citation.normalized,
    year: citation.year,
    courtOrSeries: citation.courtOrSeries,
    numberOrPage: citation.numberOrPage,
    statuteTitle: citation.statuteTitle,
    jurisdiction: citation.jurisdiction,
    pinpoint: citation.pinpoint,
    precedingCaseHint: citation.precedingCaseHint,
    resolved,
    isOfficialDomain: resolved ? isOfficialLegalDomain(domain) : false,
    isGovAu: resolved ? isGovAuDomain(domain) : false,
    isJadeIo: resolved ? isJadeDomain(domain) : false,
    matchScore: bestScore,
    matchReason: resolved ? bestReason : undefined,
    source:
      resolved && bestSource
        ? {
            index: bestSource.index,
            title: bestSource.title,
            domain: bestSource.domain,
            uri: bestSource.uri,
          }
        : undefined,
  };
}

export function resolveAglc4CitationsInText(
  text: string,
  sources: Aglc4ContextSource[],
  preferredSourceIndices?: number[]
): Aglc4TextSegment[] {
  if (!text) return [{ type: 'text', text: '' }];
  const parsed = parseAglc4Citations(text);
  if (parsed.length === 0) return [{ type: 'text', text }];

  const segments: Aglc4TextSegment[] = [];
  let cursor = 0;
  for (const item of parsed) {
    if (item.startIndex > cursor) {
      segments.push({ type: 'text', text: text.slice(cursor, item.startIndex) });
    }
    segments.push({
      type: 'citation',
      citation: buildResolvedRecord(item, sources, preferredSourceIndices),
    });
    cursor = item.endIndex;
  }
  if (cursor < text.length) {
    segments.push({ type: 'text', text: text.slice(cursor) });
  }
  return segments;
}

export type Aglc4TextInput = string | { text: string; preferredSourceIndices?: number[] };

export function resolveAglc4Citations(
  texts: Aglc4TextInput[],
  sources: Aglc4ContextSource[]
): ResolvedCitationRecord[] {
  const seen = new Map<string, { citation: ParsedAglc4Citation; preferredSourceIndices?: number[] }>();
  for (const entry of texts) {
    const text = typeof entry === 'string' ? entry : entry?.text;
    const preferredSourceIndices = typeof entry === 'string' ? undefined : entry?.preferredSourceIndices;
    if (!text) continue;
    for (const parsed of parseAglc4Citations(text)) {
      const key = `${parsed.kind}:${parsed.normalized.toLowerCase()}`;
      const existing = seen.get(key);
      if (!existing) {
        seen.set(key, {
          citation: parsed,
          preferredSourceIndices: preferredSourceIndices ? [...preferredSourceIndices] : undefined,
        });
      } else if (preferredSourceIndices && preferredSourceIndices.length > 0) {
        const merged = new Set([...(existing.preferredSourceIndices || []), ...preferredSourceIndices]);
        existing.preferredSourceIndices = Array.from(merged);
      }
    }
  }

  const resolvedRecords: ResolvedCitationRecord[] = [];
  for (const { citation, preferredSourceIndices } of seen.values()) {
    resolvedRecords.push(buildResolvedRecord(citation, sources, preferredSourceIndices));
  }

  return resolvedRecords.sort((a, b) => Number(b.resolved) - Number(a.resolved) || b.matchScore - a.matchScore);
}

export function extractUniqueResolvedAglc4Citations(
  texts: Aglc4TextInput[],
  sources: Aglc4ContextSource[]
): ResolvedCitationRecord[] {
  return resolveAglc4Citations(texts, sources);
}
