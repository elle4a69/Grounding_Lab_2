import type {
  AustralianJurisdictionCode,
  AuslawAdapterRunStatus,
  CauseOfActionSpec,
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
} from '../lib/courtHierarchy.ts';
import { isOfficialLegalDomain } from '../lib/aglc4Resolver.ts';
import type { AuslawApiClient } from './auslawAdapter.ts';

export interface CitatorCheckEvidence {
  citation: string;
  citatorVerified: boolean;
  judicialTreatment: JudicialTreatment;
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

  // 1. Direct match in server-side resolved AGLC4 citations
  const matchedResolved = resolvedCitations.find((rc) => {
    if (!rc.resolved || !rc.source?.uri) return false;
    const rcNorm = normalizeCitationKey(rc.normalized);
    const rcCompact = compactAlnum(rc.normalized);
    return (
      (citNorm && rcNorm === citNorm) ||
      (citCompact.length >= 6 && (rcCompact.includes(citCompact) || citCompact.includes(rcCompact)))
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
    if (citCompact.length >= 6 && hayCompact.includes(citCompact)) {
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
    const citator = citKey ? citatorMap.get(citKey) : undefined;
    const grounded = matchGroundedSourceEvidence(citText, caseNameText, resolvedCitations, sources);

    const citatorVerified = Boolean(citator?.citatorVerified);
    const verified = citatorVerified || Boolean(grounded.verifiedInSources && grounded.verifiedUrl);

    const judicialTreatment: JudicialTreatment = citatorVerified
      ? citator!.judicialTreatment
      : verified
        ? 'followed'
        : 'unverified';

    const hierarchy = computeAustralianBindingStatus({
      citation: citText,
      courtLevel: coerceTrimmedString(citator?.court) || courtHintText,
      targetJurisdiction,
      judicialTreatment,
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
    };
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
      court: evalRes.normalizedCourtLevel || entry.court,
      verifiedUrl: evalRes.verifiedUrl || entry.verifiedUrl,
      jadeArticleId: evalRes.jadeArticleId,
      citatorVerified: evalRes.citatorVerified,
      judicialTreatment: evalRes.judicialTreatment,
      bindingStatus: evalRes.bindingStatus,
      pinpointExcerpt: evalRes.pinpointExcerpt,
    });
  }

  // 3. Helper for element-level verifiedAuthorities[]
  const filterElementAuthorities = (
    auths: VerifiedAuthorityRef[],
    sourceField: string
  ): VerifiedAuthorityRef[] => {
    const kept: VerifiedAuthorityRef[] = [];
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
      verifiedCount += 1;
      kept.push({
        ...ref,
        courtLevel: evalRes.normalizedCourtLevel || ref.courtLevel,
        verifiedUrl: evalRes.verifiedUrl || ref.verifiedUrl,
        jadeArticleId: evalRes.jadeArticleId,
        citatorVerified: evalRes.citatorVerified,
        judicialTreatment: evalRes.judicialTreatment,
        bindingStatus: evalRes.bindingStatus,
        pinpointExcerpt: evalRes.pinpointExcerpt,
      });
    }
    return kept;
  };

  const cleanCausesOfAction: CauseOfActionSpec[] = (payload.causesOfAction || []).map((coa) => ({
    ...coa,
    elements: (coa.elements || []).map((el) => ({
      ...el,
      verifiedAuthorities: filterElementAuthorities(
        el.verifiedAuthorities || [],
        `causesOfAction.${coa.id}.elements.${el.elementKey}.verifiedAuthorities`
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
          `equitableInterests.${eq.id}.elements.${el.elementKey}.verifiedAuthorities`
        ),
      })),
    })
  );

  return {
    payload: {
      ...payload,
      leadingAuthorities: cleanLeadingAuthorities,
      precedentLineage: cleanPrecedentLineage,
      causesOfAction: cleanCausesOfAction,
      equitableInterests: cleanEquitableInterests,
      quarantinedCitations: quarantined,
      coverageGaps: Array.from(gapLines),
    },
    quarantinedCount: quarantined.length,
    verifiedCount,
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
    // Collect unique citations + optional caseName & pinpoint across all authority containers
    const uniqueTargets = new Map<
      string,
      { citation: string; caseName?: string; pinpoint?: string }
    >();

    const addTarget = (citation?: string, caseName?: string, pinpoint?: string) => {
      const citText = coerceTrimmedString(citation);
      const norm = normalizeCitationKey(citText);
      if (!norm) return;
      if (!uniqueTargets.has(norm)) {
        uniqueTargets.set(norm, {
          citation: citText,
          caseName: coerceTrimmedString(caseName) || undefined,
          pinpoint: coerceTrimmedString(pinpoint) || undefined,
        });
      }
    };

    for (const a of payload.leadingAuthorities || []) {
      addTarget(a.neutralCitation, a.caseName);
    }
    for (const p of payload.precedentLineage || []) {
      addTarget(p.citation, p.authority, p.pinpointParagraph);
    }
    for (const c of payload.causesOfAction || []) {
      for (const el of c.elements || []) {
        for (const a of el.verifiedAuthorities || []) {
          addTarget(a.citation, a.caseName, a.pinpointParagraph);
        }
      }
    }
    for (const eq of payload.equitableInterests || []) {
      for (const el of eq.elements || []) {
        for (const a of el.verifiedAuthorities || []) {
          addTarget(a.citation, a.caseName, a.pinpointParagraph);
        }
      }
    }

    // Cap live citator calls to keep latency predictable (max 15 distinct citations per discovery call)
    const targets = Array.from(uniqueTargets.entries()).slice(0, 15);
    citationsChecked = targets.length;

    await Promise.all(
      targets.map(async ([citKey, target]) => {
        try {
          const valRes = await auslawClient.validateCitation(target.citation, false);
          const data = valRes.data;
          let isVerified = Boolean(
            valRes.ok &&
              data &&
              (data.valid === true ||
                data.verified === true ||
                data.exists === true ||
                data.ok === true && Boolean(data.url || data.canonical_url || data.article_id || data.jade_article_id))
          );
          let verifiedUrl =
            data?.canonical_url || data?.public_mnc_url || data?.url || undefined;
          let jadeArticleId =
            data?.jade_article_id !== undefined
              ? String(data.jade_article_id)
              : data?.article_id !== undefined
                ? String(data.article_id)
                : undefined;
          let court = coerceTrimmedString(data?.court) || undefined;
          let resolvedCaseName =
            coerceTrimmedString(data?.case_name) ||
            coerceTrimmedString(data?.caseName) ||
            target.caseName;
          const treatmentSignals: Array<string | undefined> = [
            data?.treatment,
            data?.authority_currency,
          ];

          // Secondary check via GET /api/citations/search if validate didn't confirm URL/article
          if (!isVerified || !verifiedUrl) {
            const searchRes = await auslawClient.searchCitation(target.citation);
            if (searchRes.ok && searchRes.data) {
              const sData = searchRes.data as Record<string, unknown>;
              const resultsArr = Array.isArray(sData.results) ? sData.results : [];
              const first = resultsArr[0] as Record<string, unknown> | undefined;
              if (first && (first.url || first.canonical_url || first.article_id)) {
                isVerified = true;
                verifiedUrl =
                  verifiedUrl ||
                  String(first.canonical_url || first.public_mnc_url || first.url || '');
                if (!jadeArticleId && first.article_id) {
                  jadeArticleId = String(first.article_id);
                }
                if (!court && typeof first.court === 'string') court = first.court;
                if (!resolvedCaseName && typeof first.title === 'string') {
                  resolvedCaseName = first.title;
                }
              }
            }
          }

          let pinpointExcerpt: string | undefined;

          if (isVerified) {
            citationsVerified += 1;

            // Fetch citing cases for judicial treatment signal when caseName is available
            if (resolvedCaseName) {
              const citingRes = await auslawClient.getCitingCases(resolvedCaseName, 12, 0);
              if (citingRes.ok && citingRes.data) {
                const list =
                  (Array.isArray(citingRes.data.results) ? citingRes.data.results : null) ||
                  (Array.isArray(citingRes.data.citing_cases) ? citingRes.data.citing_cases : []);
                for (const item of list.slice(0, 12)) {
                  const rec = item as Record<string, unknown>;
                  if (typeof rec.treatment === 'string') treatmentSignals.push(rec.treatment);
                  if (typeof rec.judicial_treatment === 'string') {
                    treatmentSignals.push(rec.judicial_treatment);
                  }
                  if (typeof rec.signal === 'string') treatmentSignals.push(rec.signal);
                }
              }
            }

            // Enrich via JADE deep judgment if article_id is known
            const pinpointNum = extractParagraphNumber(target.pinpoint);
            if (jadeArticleId) {
              const jadeRes = await auslawClient.getJadeCase(
                jadeArticleId,
                pinpointNum ? Math.max(1, pinpointNum - 1) : 1,
                pinpointNum ? 5 : 15
              );
              if (jadeRes.ok && jadeRes.data) {
                const jd = jadeRes.data;
                verifiedUrl = jd.canonical_url || jd.public_mnc_url || jd.url || verifiedUrl;
                if (jd.court) court = coerceTrimmedString(jd.court) || court;
                if (typeof jd.authority_currency === 'string') {
                  treatmentSignals.push(jd.authority_currency);
                }
                if (Array.isArray(jd.paragraphs) && jd.paragraphs.length > 0) {
                  const rawPara = jd.paragraphs[0];
                  const text =
                    typeof rawPara === 'string'
                      ? rawPara
                      : typeof rawPara?.text === 'string'
                        ? rawPara.text
                        : '';
                  if (text.trim()) {
                    pinpointExcerpt = text.trim().slice(0, 420);
                  }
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

          citatorMap.set(citKey, {
            citation: target.citation,
            citatorVerified: isVerified,
            judicialTreatment: isVerified ? inferJudicialTreatment(treatmentSignals) : 'unverified',
            verifiedUrl: verifiedUrl || undefined,
            jadeArticleId,
            pinpointExcerpt,
            court,
            caseName: resolvedCaseName,
          });
        } catch {
          citatorMap.set(citKey, {
            citation: target.citation,
            citatorVerified: false,
            judicialTreatment: 'unverified',
          });
        }
      })
    );

    // Optional point-in-time statutory overlay verification via POST /v1/extract-sections
    if (asAtDate && Array.isArray(payload.statutoryOverlays) && payload.statutoryOverlays.length > 0) {
      const updatedOverlays: StatutoryOverlaySpec[] = await Promise.all(
        payload.statutoryOverlays.slice(0, 6).map(async (ov) => {
          if (!ov.act || !ov.sections || ov.sections.length === 0) {
            return { ...ov, asAtDate };
          }
          try {
            const secRes = await auslawClient.extractSections({
              jurisdiction: String(ov.jurisdiction || targetJurisdiction),
              title: ov.act,
              as_at: asAtDate,
              sections: ov.sections.slice(0, 5),
              document_type: 'legislation',
            });
            const foundAny = Boolean(
              secRes.ok &&
                secRes.data &&
                Array.isArray(secRes.data.sections) &&
                secRes.data.sections.some((s) => s.found !== false && Boolean(s.text))
            );
            if (foundAny) sectionsVerifiedAsAt += 1;
            return {
              ...ov,
              asAtDate,
              asAtVerified: foundAny,
            };
          } catch {
            return { ...ov, asAtDate, asAtVerified: false };
          }
        })
      );
      payload.statutoryOverlays = [
        ...updatedOverlays,
        ...payload.statutoryOverlays.slice(6).map((ov) => ({ ...ov, asAtDate })),
      ];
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
