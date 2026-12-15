import { NS } from '@tutorials/ontology/constants.js';
import type { ClassPropertyInfo } from '@tutorials/ontology/rdf-model.js';
import type { ClassInstanceItem } from '../api/ontology-api';

export interface GovernanceBadgeData {
  requestId?: string | null;
  canonicalName?: string | null;
  nameType?: string | null;
  productCategory?: string | null;
  approvedAbbreviation?: string | null;
  status?: string | null;
}

export type PropertyCheckStatus = 'conforming' | 'violation' | 'not-projected';

export interface PropertyCheckResult {
  path: string;
  pathCurie: string;
  status: PropertyCheckStatus;
  valuesFound: string[];
  violations: string[];
  inheritedFromCurie?: string;
}

export interface InstanceConformanceResult {
  iri: string;
  slug: string;
  label: string;
  status: 'conforming' | 'partial' | 'violation';
  checkedCount: number;
  violationCount: number;
  notProjectedCount: number;
  checks: PropertyCheckResult[];
}

export interface ShaclConformanceSummary {
  classIri: string;
  totalInstances: number;
  conformantCount: number;
  fullyVerifiedCount: number;
  partialVerifiedCount: number;
  violationInstanceCount: number;
  totalConstraints: number;
  notProjectedPaths: string[];
  results: InstanceConformanceResult[];
}

/**
 * Safely parse the Admin-only Naming Center `governanceBadge` JSON string.
 * Returns null for anonymous callers (where server sends null) or malformed JSON.
 */
export function parseGovernanceBadge(
  raw: string | null | undefined
): GovernanceBadgeData | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const strOrNull = (key: string): string | null =>
      typeof obj[key] === 'string' && obj[key].trim() !== '' ? String(obj[key]) : null;
    const result: GovernanceBadgeData = {
      requestId: strOrNull('requestId'),
      canonicalName: strOrNull('canonicalName'),
      nameType: strOrNull('nameType'),
      productCategory: strOrNull('productCategory'),
      approvedAbbreviation: strOrNull('approvedAbbreviation'),
      status: strOrNull('status'),
    };
    const hasAnyField = Object.values(result).some((v) => v !== null);
    return hasAnyField ? result : null;
  } catch {
    return null;
  }
}

/**
 * Extract the values available in a lightweight `ClassInstanceItem` preview for a
 * given RDF property path IRI.
 *
 * Returns `{ projected: false, values: [] }` when the lightweight preview payload
 * does not project that property (so callers never emit false-positive SHACL failures!).
 */
function projectPreviewPropertyValues(
  item: ClassInstanceItem,
  badge: GovernanceBadgeData | null,
  pathIri: string
): { projected: boolean; values: string[] } {
  const nonEmpty = (v: string | null | undefined): string[] =>
    typeof v === 'string' && v.trim().length > 0 ? [v.trim()] : [];

  if (pathIri === `${NS.KG}slug`) {
    return { projected: true, values: nonEmpty(item.slug) };
  }
  if (
    pathIri === `${NS.RDFS}label` ||
    pathIri === `${NS.KG}name` ||
    pathIri === `${NS.KG}title`
  ) {
    return { projected: true, values: nonEmpty(item.label) };
  }
  if (pathIri === `${NS.KG}altLabel` || pathIri === `${NS.SKOS}altLabel`) {
    const alts = Array.isArray(item.altLabels)
      ? item.altLabels.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
      : [];
    return { projected: true, values: alts };
  }

  // Admin Naming Center governance fields (#3480) are only projected when badge is present
  if (badge) {
    if (pathIri === `${NS.KG}namingRequestId`) {
      return { projected: true, values: nonEmpty(badge.requestId) };
    }
    if (pathIri === `${NS.KG}nameType`) {
      return { projected: true, values: nonEmpty(badge.nameType) };
    }
    if (pathIri === `${NS.KG}productCategory`) {
      return { projected: true, values: nonEmpty(badge.productCategory) };
    }
    if (pathIri === `${NS.KG}approvedAbbreviation`) {
      return { projected: true, values: nonEmpty(badge.approvedAbbreviation) };
    }
  }

  return { projected: false, values: [] };
}

function hasShaclConstraints(prop: ClassPropertyInfo): boolean {
  return (
    prop.minCount !== null ||
    prop.maxCount !== null ||
    Boolean(prop.pattern) ||
    (Array.isArray(prop.inValues) && prop.inValues.length > 0)
  );
}

/**
 * Evaluate sample ABox instances from `previewClassInstances` against the effective
 * SHACL `sh:PropertyShape` constraints (own + inherited via `getInheritedProperties`).
 *
 * Explicitly separates:
 *  - `conforming`: property projected in preview and satisfies minCount/maxCount/pattern/in
 *  - `violation`: property projected in preview and violates one or more SHACL constraints
 *  - `not-projected`: property is not included in the lightweight preview payload
 */
export function evaluateShaclConformance(params: {
  classIri: string;
  items: ClassInstanceItem[];
  ownProperties: ClassPropertyInfo[];
  inheritedProperties: ClassPropertyInfo[];
}): ShaclConformanceSummary {
  const { classIri, items, ownProperties, inheritedProperties } = params;

  // Merge own + inherited constraints (own shadows inherited on same path)
  const seenPaths = new Set<string>();
  const effectiveConstraints: ClassPropertyInfo[] = [];
  for (const prop of [...ownProperties, ...inheritedProperties]) {
    if (seenPaths.has(prop.path)) continue;
    seenPaths.add(prop.path);
    if (hasShaclConstraints(prop)) {
      effectiveConstraints.push(prop);
    }
  }

  // Pre-compile patterns safely so invalid user regexes never throw
  const compiledPatterns = new Map<string, { regex: RegExp | null; error: string | null }>();
  for (const prop of effectiveConstraints) {
    if (prop.pattern) {
      try {
        compiledPatterns.set(prop.path, { regex: new RegExp(prop.pattern), error: null });
      } catch (err) {
        compiledPatterns.set(prop.path, {
          regex: null,
          error: `Invalid sh:pattern regex "${prop.pattern}": ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
  }

  const notProjectedSet = new Set<string>();
  const results: InstanceConformanceResult[] = [];
  let fullyVerifiedCount = 0;
  let partialVerifiedCount = 0;
  let violationInstanceCount = 0;

  for (const item of items) {
    const badge = parseGovernanceBadge(item.governanceBadge);
    const checks: PropertyCheckResult[] = [];
    let checkedCount = 0;
    let violationCount = 0;
    let notProjectedCount = 0;

    for (const constraint of effectiveConstraints) {
      const projection = projectPreviewPropertyValues(item, badge, constraint.path);
      if (!projection.projected) {
        notProjectedCount++;
        notProjectedSet.add(constraint.pathCurie);
        checks.push({
          path: constraint.path,
          pathCurie: constraint.pathCurie,
          status: 'not-projected',
          valuesFound: [],
          violations: [],
          inheritedFromCurie: constraint.inheritedFromCurie,
        });
        continue;
      }

      checkedCount++;
      const vals = projection.values;
      const violations: string[] = [];

      if (constraint.minCount !== null && vals.length < constraint.minCount) {
        violations.push(
          `${constraint.pathCurie}: found ${vals.length} value(s), requires sh:minCount ${constraint.minCount}`
        );
      }
      if (constraint.maxCount !== null && vals.length > constraint.maxCount) {
        violations.push(
          `${constraint.pathCurie}: found ${vals.length} value(s), exceeds sh:maxCount ${constraint.maxCount}`
        );
      }
      if (constraint.pattern) {
        const compiled = compiledPatterns.get(constraint.path);
        if (compiled?.error) {
          violations.push(`${constraint.pathCurie}: ${compiled.error}`);
        } else if (compiled?.regex) {
          for (const val of vals) {
            if (!compiled.regex.test(val)) {
              violations.push(
                `${constraint.pathCurie}: "${val}" does not match sh:pattern /${constraint.pattern}/`
              );
            }
          }
        }
      }
      if (Array.isArray(constraint.inValues) && constraint.inValues.length > 0) {
        for (const val of vals) {
          if (!constraint.inValues.includes(val)) {
            violations.push(
              `${constraint.pathCurie}: "${val}" is not in sh:in (${constraint.inValues.join(', ')})`
            );
          }
        }
      }

      const status: PropertyCheckStatus = violations.length > 0 ? 'violation' : 'conforming';
      if (status === 'violation') violationCount++;
      checks.push({
        path: constraint.path,
        pathCurie: constraint.pathCurie,
        status,
        valuesFound: vals,
        violations,
        inheritedFromCurie: constraint.inheritedFromCurie,
      });
    }

    let instanceStatus: 'conforming' | 'partial' | 'violation';
    if (violationCount > 0) {
      instanceStatus = 'violation';
      violationInstanceCount++;
    } else if (notProjectedCount > 0) {
      instanceStatus = 'partial';
      partialVerifiedCount++;
    } else {
      instanceStatus = 'conforming';
      fullyVerifiedCount++;
    }

    results.push({
      iri: item.iri,
      slug: item.slug,
      label: item.label,
      status: instanceStatus,
      checkedCount,
      violationCount,
      notProjectedCount,
      checks,
    });
  }

  return {
    classIri,
    totalInstances: items.length,
    conformantCount: fullyVerifiedCount + partialVerifiedCount,
    fullyVerifiedCount,
    partialVerifiedCount,
    violationInstanceCount,
    totalConstraints: effectiveConstraints.length,
    notProjectedPaths: [...notProjectedSet].sort(),
    results,
  };
}
