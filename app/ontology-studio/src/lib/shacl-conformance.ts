import { NS } from '@tutorials/ontology/constants.js';
import type {
  ClassPropertyInfo,
  OntologyClassInfo,
  ShaclPropertyInfo,
} from '@tutorials/ontology/rdf-model.js';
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

export type InstanceConformanceStatus =
  | 'conforming'
  | 'partial'
  | 'unverifiable'
  | 'violation';

export interface InstanceConformanceResult {
  iri: string;
  slug: string;
  label: string;
  status: InstanceConformanceStatus;
  checkedCount: number;
  violationCount: number;
  notProjectedCount: number;
  checks: PropertyCheckResult[];
}

export interface ShaclConformanceSummary {
  classIri: string;
  totalInstances: number;
  /** Instances with 0 violations and at least 1 verified constraint (fully + partially verified). */
  conformantCount: number;
  /** Instances with 0 violations, >= 1 verified constraint, and 0 unprojected constraints. */
  fullyVerifiedCount: number;
  /** Instances with 0 violations, >= 1 verified constraint, and >= 1 unprojected constraint. */
  partialVerifiedCount: number;
  /** Instances where 0 constraints could be verified from the preview payload. */
  unverifiableCount: number;
  /** Instances with >= 1 SHACL violation. */
  violationInstanceCount: number;
  totalConstraints: number;
  notProjectedPaths: string[];
  results: InstanceConformanceResult[];
}

interface CumulativePropertyConstraint {
  path: string;
  pathCurie: string;
  minCount: number | null;
  maxCount: number | null;
  patterns: string[];
  inValueSets: string[][];
  inheritedFromCurie?: string;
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
 * Extract the values provably available in a lightweight `ClassInstanceItem` preview
 * for a given RDF property path IRI.
 *
 * Because `previewClassInstances` computes `item.label` via
 * `COALESCE(rdfs:label, kg:name, kg:title)` falling back to the URL slug:
 *  - `kg:name` and `kg:title` are treated as `not-projected` (never falsely verified from a coalesced label).
 *  - `rdfs:label` is only treated as projected when `item.label` is empty (provably missing) OR
 *    non-empty and distinct from the raw slug fallback (`item.label.trim() !== item.slug.trim()`).
 *    When `item.label` equals the raw slug fallback, we cannot prove `rdfs:label` existed in RDF,
 *    so it is honestly marked `not-projected`.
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

  if (pathIri === `${NS.RDFS}label`) {
    const lbl = typeof item.label === 'string' ? item.label.trim() : '';
    const slg = typeof item.slug === 'string' ? item.slug.trim() : '';
    if (!lbl) {
      // Empty label even after fallback means rdfs:label is definitely absent
      return { projected: true, values: [] };
    }
    if (slg && lbl === slg) {
      // Identical to raw URL slug fallback — cannot prove rdfs:label triple exists
      return { projected: false, values: [] };
    }
    return { projected: true, values: [lbl] };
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

  // kg:name, kg:title, and any custom/non-projected properties are honestly not-projected
  return { projected: false, values: [] };
}

function hasShaclConstraints(prop: Pick<ShaclPropertyInfo, 'minCount' | 'maxCount' | 'pattern' | 'inValues'>): boolean {
  return (
    prop.minCount !== null ||
    prop.maxCount !== null ||
    Boolean(prop.pattern) ||
    (Array.isArray(prop.inValues) && prop.inValues.length > 0)
  );
}

/**
 * Cycle-safe BFS over `rdfs:subClassOf*` collecting EVERY SHACL property shape
 * from `classIri` and all its ancestors cumulatively (logical conjunction — child
 * shapes NEVER shadow parent `minCount`, `maxCount`, `pattern`, or `sh:in` constraints!).
 */
export function collectCumulativeShaclConstraints(
  classes: OntologyClassInfo[],
  classIri: string
): CumulativePropertyConstraint[] {
  const byIri = new Map(classes.map((c) => [c.iri, c]));
  const target = byIri.get(classIri);
  if (!target) return [];

  const mergedByPath = new Map<string, CumulativePropertyConstraint>();

  const absorb = (prop: ShaclPropertyInfo, fromCurie?: string) => {
    if (!hasShaclConstraints(prop)) return;
    let acc = mergedByPath.get(prop.path);
    if (!acc) {
      acc = {
        path: prop.path,
        pathCurie: prop.pathCurie,
        minCount: null,
        maxCount: null,
        patterns: [],
        inValueSets: [],
        inheritedFromCurie: fromCurie,
      };
      mergedByPath.set(prop.path, acc);
    }
    if (prop.minCount !== null) {
      acc.minCount = acc.minCount === null ? prop.minCount : Math.max(acc.minCount, prop.minCount);
    }
    if (prop.maxCount !== null) {
      acc.maxCount = acc.maxCount === null ? prop.maxCount : Math.min(acc.maxCount, prop.maxCount);
    }
    if (prop.pattern && !acc.patterns.includes(prop.pattern)) {
      acc.patterns.push(prop.pattern);
    }
    if (Array.isArray(prop.inValues) && prop.inValues.length > 0) {
      const key = prop.inValues.join('\u0000');
      const dup = acc.inValueSets.some((s) => s.join('\u0000') === key);
      if (!dup) acc.inValueSets.push([...prop.inValues]);
    }
  };

  // Own shapes (from shaclProperties + merged properties for functional maxCount=1)
  for (const sp of target.shaclProperties) absorb(sp);
  for (const dp of target.properties) absorb(dp);

  // Ancestor shapes via cycle-safe BFS
  const visited = new Set<string>([classIri]);
  const queue: string[] = [...target.superClasses];
  while (queue.length > 0) {
    const ancestorIri = queue.shift()!;
    if (visited.has(ancestorIri)) continue;
    visited.add(ancestorIri);
    const ancestor = byIri.get(ancestorIri);
    if (!ancestor) continue;

    for (const sp of ancestor.shaclProperties) absorb(sp, ancestor.curie);
    for (const dp of ancestor.properties) absorb(dp, ancestor.curie);

    for (const parent of ancestor.superClasses) {
      if (!visited.has(parent)) queue.push(parent);
    }
  }

  return [...mergedByPath.values()];
}

function mergePropertyListsCumulatively(
  ownProperties: ClassPropertyInfo[],
  inheritedProperties: ClassPropertyInfo[]
): CumulativePropertyConstraint[] {
  const mergedByPath = new Map<string, CumulativePropertyConstraint>();
  const absorb = (prop: ClassPropertyInfo) => {
    if (!hasShaclConstraints(prop)) return;
    let acc = mergedByPath.get(prop.path);
    if (!acc) {
      acc = {
        path: prop.path,
        pathCurie: prop.pathCurie,
        minCount: null,
        maxCount: null,
        patterns: [],
        inValueSets: [],
        inheritedFromCurie: prop.inheritedFromCurie,
      };
      mergedByPath.set(prop.path, acc);
    }
    if (prop.minCount !== null) {
      acc.minCount = acc.minCount === null ? prop.minCount : Math.max(acc.minCount, prop.minCount);
    }
    if (prop.maxCount !== null) {
      acc.maxCount = acc.maxCount === null ? prop.maxCount : Math.min(acc.maxCount, prop.maxCount);
    }
    if (prop.pattern && !acc.patterns.includes(prop.pattern)) {
      acc.patterns.push(prop.pattern);
    }
    if (Array.isArray(prop.inValues) && prop.inValues.length > 0) {
      const key = prop.inValues.join('\u0000');
      const dup = acc.inValueSets.some((s) => s.join('\u0000') === key);
      if (!dup) acc.inValueSets.push([...prop.inValues]);
    }
  };
  for (const p of ownProperties) absorb(p);
  for (const p of inheritedProperties) absorb(p);
  return [...mergedByPath.values()];
}

/**
 * Evaluate sample ABox instances from `previewClassInstances` against the cumulative
 * SHACL `sh:PropertyShape` constraints of `classIri` and all its superclasses.
 *
 * Pass `classes` (full extracted class list) for exact non-shadowed inheritance
 * traversal; falls back to cumulative merging of `ownProperties` + `inheritedProperties`.
 */
export function evaluateShaclConformance(params: {
  classIri: string;
  items: ClassInstanceItem[];
  classes?: OntologyClassInfo[];
  ownProperties?: ClassPropertyInfo[];
  inheritedProperties?: ClassPropertyInfo[];
}): ShaclConformanceSummary {
  const { classIri, items, classes, ownProperties = [], inheritedProperties = [] } = params;

  const effectiveConstraints = classes
    ? collectCumulativeShaclConstraints(classes, classIri)
    : mergePropertyListsCumulatively(ownProperties, inheritedProperties);

  // Pre-compile all patterns safely so invalid user regexes never throw
  const compiledPatterns = new Map<string, { regex: RegExp | null; error: string | null }>();
  for (const constraint of effectiveConstraints) {
    for (const pat of constraint.patterns) {
      if (compiledPatterns.has(pat)) continue;
      try {
        compiledPatterns.set(pat, { regex: new RegExp(pat), error: null });
      } catch (err) {
        compiledPatterns.set(pat, {
          regex: null,
          error: `Invalid sh:pattern regex "${pat}": ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
  }

  const notProjectedSet = new Set<string>();
  const results: InstanceConformanceResult[] = [];
  let fullyVerifiedCount = 0;
  let partialVerifiedCount = 0;
  let unverifiableCount = 0;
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
      for (const pat of constraint.patterns) {
        const compiled = compiledPatterns.get(pat);
        if (compiled?.error) {
          violations.push(`${constraint.pathCurie}: ${compiled.error}`);
        } else if (compiled?.regex) {
          for (const val of vals) {
            if (!compiled.regex.test(val)) {
              violations.push(
                `${constraint.pathCurie}: "${val}" does not match sh:pattern /${pat}/`
              );
            }
          }
        }
      }
      for (const inList of constraint.inValueSets) {
        for (const val of vals) {
          if (!inList.includes(val)) {
            violations.push(
              `${constraint.pathCurie}: "${val}" is not in sh:in (${inList.join(', ')})`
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

    let instanceStatus: InstanceConformanceStatus;
    if (violationCount > 0) {
      instanceStatus = 'violation';
      violationInstanceCount++;
    } else if (effectiveConstraints.length > 0 && checkedCount === 0) {
      instanceStatus = 'unverifiable';
      unverifiableCount++;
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
    unverifiableCount,
    violationInstanceCount,
    totalConstraints: effectiveConstraints.length,
    notProjectedPaths: [...notProjectedSet].sort(),
    results,
  };
}
