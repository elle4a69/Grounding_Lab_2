import type { SearchRunRecord } from '../types/search.ts';

export interface SetDiffResult {
  shared: string[];
  onlyA: string[];
  onlyB: string[];
  jaccardPercent: number;
}

export interface JsonFieldDiffItem {
  key: string;
  status: 'identical' | 'changed' | 'only_a' | 'only_b';
  valueA: string;
  valueB: string;
}

export interface RunComparisonReport {
  queryDiff: SetDiffResult;
  domainDiff: SetDiffResult;
  urlDiff: SetDiffResult;
  groundingCoverageA: number;
  groundingCoverageB: number;
  fieldDiffs: JsonFieldDiffItem[];
}

function computeSetDiff(listA: string[], listB: string[]): SetDiffResult {
  const setA = new Set(listA.map((s) => s.trim()).filter(Boolean));
  const setB = new Set(listB.map((s) => s.trim()).filter(Boolean));
  const shared: string[] = [];
  const onlyA: string[] = [];
  const onlyB: string[] = [];

  for (const item of setA) {
    if (setB.has(item)) shared.push(item);
    else onlyA.push(item);
  }
  for (const item of setB) {
    if (!setA.has(item)) onlyB.push(item);
  }

  const unionSize = setA.size + setB.size - shared.length;
  const jaccardPercent = unionSize === 0 ? 100 : Math.round((shared.length / unionSize) * 100);
  return { shared, onlyA, onlyB, jaccardPercent };
}

function computeCoverage(run: SearchRunRecord): number {
  if (!run.claimMappings.length) return 0;
  const grounded = run.claimMappings.filter((c) => c.groundingStatus !== 'ungrounded').length;
  return Math.round((grounded / run.claimMappings.length) * 100);
}

function formatVal(val: unknown): string {
  if (val === undefined) return '—';
  if (typeof val === 'string') return val;
  return JSON.stringify(val, null, 2);
}

export function compareRuns(runA: SearchRunRecord, runB: SearchRunRecord): RunComparisonReport {
  const queryDiff = computeSetDiff(runA.executedQueries, runB.executedQueries);
  const domainDiff = computeSetDiff(
    runA.sources.map((s) => s.domain),
    runB.sources.map((s) => s.domain)
  );
  const urlDiff = computeSetDiff(
    runA.sources.map((s) => s.uri),
    runB.sources.map((s) => s.uri)
  );

  const objA =
    runA.structuredOutput && typeof runA.structuredOutput === 'object'
      ? (runA.structuredOutput as Record<string, unknown>)
      : { value: runA.structuredOutput };
  const objB =
    runB.structuredOutput && typeof runB.structuredOutput === 'object'
      ? (runB.structuredOutput as Record<string, unknown>)
      : { value: runB.structuredOutput };

  const allKeys = Array.from(new Set([...Object.keys(objA), ...Object.keys(objB)]));
  const fieldDiffs: JsonFieldDiffItem[] = allKeys.map((key) => {
    const hasA = key in objA;
    const hasB = key in objB;
    const strA = formatVal(objA[key]);
    const strB = formatVal(objB[key]);

    let status: JsonFieldDiffItem['status'] = 'identical';
    if (hasA && !hasB) status = 'only_a';
    else if (!hasA && hasB) status = 'only_b';
    else if (strA !== strB) status = 'changed';

    return { key, status, valueA: strA, valueB: strB };
  });

  return {
    queryDiff,
    domainDiff,
    urlDiff,
    groundingCoverageA: computeCoverage(runA),
    groundingCoverageB: computeCoverage(runB),
    fieldDiffs,
  };
}
