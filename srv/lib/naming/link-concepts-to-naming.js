// srv/lib/naming/link-concepts-to-naming.js
//
// Phase 4 (#3384): Knowledge Graph <-> SAP Naming Center integration &
// inline glossary feed builder.
//
// 1. `linkConceptsToNaming({ db, commit = false })`:
//    - Matches active `Concepts` to `NamingEntries` by slug, canonicalName,
//      approvedAbbreviation, or `NamingTermMappings` (e.g. a concept extracted
//      under an older name or abbreviation).
//    - Sets `NamingEntries.concept_ID = concept.ID`.
//    - Aligns `Concepts.name` to the official brand-approved `canonicalName`
//      when the concept matched by exact name/slug/abbreviation.
//    - Seeds `Concepts.description` (with `descriptionStatus = 'DRAFT'`) from
//      the public-safe `NamingEntries.definition` when the concept has no
//      description yet (never overwrites an `APPROVED` or existing description).
//    - Populates `ConceptAliases` (`source = 'NAMING_CENTER'`) from
//      `approvedAbbreviation`, `formerlyKnownAs`, and HIGH-confidence
//      `NamingTermMappings`, then refreshes `Concepts.aliasSearchBlob` so
//      ⌘K palette / `/concepts/` search immediately resolves old names and
//      acronyms (e.g. "SAP CPI" -> "SAP Integration Suite").
//
// 2. `buildGlossaryFeed({ db })`:
//    - Builds the public-safe `/build/glossary` payload combining entries
//      flagged `isGlossaryTerm = true` (or linked to a published concept /
//      carrying an approvedAbbreviation in the local bundle) into `{ terms: [...] }`.
//    - Strictly uses `projectPublicNamingEntry` so no author-only fields leak.

import cds from '@sap/cds';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as yaml from 'js-yaml';
import { projectPublicNamingEntry } from './naming-queries.js';

const { SELECT, INSERT, UPDATE } = cds.ql;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATIC_GLOSSARY_YAML = path.resolve(__dirname, '..', '..', '..', 'hugo', 'data', 'glossary.yaml');

function parseJsonArray(val) {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string' && val.startsWith('[')) {
    try {
      const p = JSON.parse(val);
      return Array.isArray(p) ? p : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Link Knowledge Graph `Concepts` to `NamingEntries`, enrich blank concept
 * descriptions, and seed `ConceptAliases` + `aliasSearchBlob`.
 */
export async function linkConceptsToNaming({ db, commit = false } = {}) {
  db = db || (await cds.connect.to('db'));
  const { Concepts, ConceptAliases, NamingEntries, NamingTermMappings } = cds.entities('com.sap.developers.ims');

  const concepts = await db.run(
    SELECT.from(Concepts)
      .columns('ID', 'slug', 'name', 'description', 'descriptionStatus', 'status')
      .where({ status: 'ACTIVE' }),
  );
  if (!concepts.length) {
    return {
      conceptsChecked: 0,
      linkedCount: 0,
      newlyLinkedCount: 0,
      namesAlignedCount: 0,
      descriptionsSeeded: 0,
      aliasesInserted: 0,
      dryRun: !commit,
    };
  }

  const namingRows = await db.run(
    SELECT.from(NamingEntries).columns(
      'ID',
      'requestId',
      'slug',
      'canonicalName',
      'approvedAbbreviation',
      'definition',
      'formerlyKnownAs',
      'concept_ID',
    ),
  );

  const bySlug = new Map();
  const byNameLower = new Map();
  const byAbbrLower = new Map();
  for (const n of namingRows) {
    if (n.slug) bySlug.set(n.slug.toLowerCase(), n);
    if (n.canonicalName) byNameLower.set(n.canonicalName.toLowerCase(), n);
    if (n.approvedAbbreviation && n.approvedAbbreviation.length >= 3) {
      const firstAbbr = n.approvedAbbreviation.split(';')[0].trim().toLowerCase();
      if (firstAbbr && !byAbbrLower.has(firstAbbr)) {
        byAbbrLower.set(firstAbbr, n);
      }
    }
  }

  const allMappings = await db.run(
    SELECT.from(NamingTermMappings)
      .columns('entry_ID', 'term', 'termLower', 'kind', 'confidence')
      .where({ confidence: 'HIGH' }),
  );
  const namingById = new Map(namingRows.map((n) => [n.ID, n]));
  const mappingsByEntryId = new Map();
  const namingByMappedTermLower = new Map();
  for (const m of allMappings) {
    const list = mappingsByEntryId.get(m.entry_ID) || [];
    list.push(m);
    mappingsByEntryId.set(m.entry_ID, list);
    if (m.termLower && !namingByMappedTermLower.has(m.termLower)) {
      const parent = namingById.get(m.entry_ID);
      if (parent) namingByMappedTermLower.set(m.termLower, parent);
    }
  }

  const existingAliases = await db.run(
    SELECT.from(ConceptAliases).columns('ID', 'concept_ID', 'alias', 'aliasLower'),
  );
  const aliasSetByConcept = new Map();
  for (const a of existingAliases) {
    const s = aliasSetByConcept.get(a.concept_ID) || new Set();
    if (a.aliasLower) s.add(a.aliasLower);
    aliasSetByConcept.set(a.concept_ID, s);
  }

  let linkedCount = 0;
  let newlyLinkedCount = 0;
  let namesAlignedCount = 0;
  let descriptionsSeeded = 0;
  let aliasesInserted = 0;
  const touchedConceptIds = new Set();
  const activeConceptIds = new Set(concepts.map((c) => c.ID));
  const claimedNamingIds = new Set();

  // Resolve matches with deterministic priority (exact canonical name > slug >
  // abbreviation > mapped term, tie-broken by slug + ID) so two ACTIVE concepts
  // matching the same NamingEntries row never flip-flop `concept_ID` across runs.
  const matchedPairs = [];
  for (const concept of concepts) {
    const cNameLower = String(concept.name || '').trim().toLowerCase();
    const cSlugLower = String(concept.slug || '').trim().toLowerCase();

    let matchedNaming = null;
    let priority = 99;
    if (byNameLower.has(cNameLower)) {
      matchedNaming = byNameLower.get(cNameLower);
      priority = 1;
    } else if (bySlug.has(cSlugLower)) {
      matchedNaming = bySlug.get(cSlugLower);
      priority = 2;
    } else if (byAbbrLower.has(cNameLower)) {
      matchedNaming = byAbbrLower.get(cNameLower);
      priority = 3;
    } else if (namingByMappedTermLower.has(cNameLower)) {
      matchedNaming = namingByMappedTermLower.get(cNameLower);
      priority = 4;
    }
    if (matchedNaming) {
      matchedPairs.push({ concept, cNameLower, cSlugLower, matchedNaming, priority });
    }
  }
  matchedPairs.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    const slugCmp = String(a.concept.slug || '').localeCompare(String(b.concept.slug || ''));
    if (slugCmp !== 0) return slugCmp;
    return String(a.concept.ID || '').localeCompare(String(b.concept.ID || ''));
  });

  for (const { concept, cNameLower, cSlugLower, matchedNaming } of matchedPairs) {
    linkedCount++;

    // 1) Link NamingEntries.concept_ID -> concept.ID without stealing from
    //    another ACTIVE concept that already holds (or just claimed) the entry.
    const alreadyHeldByOtherActive = matchedNaming.concept_ID
      && matchedNaming.concept_ID !== concept.ID
      && activeConceptIds.has(matchedNaming.concept_ID);

    if (!claimedNamingIds.has(matchedNaming.ID) && !alreadyHeldByOtherActive) {
      claimedNamingIds.add(matchedNaming.ID);
      if (matchedNaming.concept_ID !== concept.ID) {
        newlyLinkedCount++;
        matchedNaming.concept_ID = concept.ID;
        if (commit) {
          await db.run(
            UPDATE(NamingEntries).set({ concept_ID: concept.ID }).where({ ID: matchedNaming.ID }),
          );
        }
      }
    }

    // 2) Enrich blank concept description & align casing when exact name/slug match
    const conceptPatch = {};
    if (
      matchedNaming.canonicalName
      && (cNameLower === matchedNaming.canonicalName.toLowerCase() || cSlugLower === matchedNaming.slug?.toLowerCase())
      && concept.name !== matchedNaming.canonicalName
    ) {
      conceptPatch.name = matchedNaming.canonicalName.slice(0, 120);
      namesAlignedCount++;
    }
    if (!concept.description && matchedNaming.definition) {
      conceptPatch.description = matchedNaming.definition.slice(0, 5000);
      conceptPatch.descriptionStatus = 'DRAFT';
      descriptionsSeeded++;
    }
    if (commit && Object.keys(conceptPatch).length > 0) {
      await db.run(UPDATE(Concepts).set(conceptPatch).where({ ID: concept.ID }));
    }

    // 3) Collect candidate aliases (approvedAbbreviation, formerlyKnownAs, HIGH mappings, and old concept.name if renamed)
    const candidateAliases = [];
    if (matchedNaming.approvedAbbreviation) {
      for (const part of matchedNaming.approvedAbbreviation.split(';')) {
        if (part.trim()) candidateAliases.push(part.trim());
      }
    }
    for (const oldName of parseJsonArray(matchedNaming.formerlyKnownAs)) {
      if (oldName && String(oldName).trim()) candidateAliases.push(String(oldName).trim());
    }
    for (const m of mappingsByEntryId.get(matchedNaming.ID) || []) {
      if (m.term && (m.kind === 'DEPRECATED_NAME' || m.kind === 'TRANCHE_RENAME' || m.kind === 'INCORRECT_TERM')) {
        candidateAliases.push(m.term.trim());
      }
    }

    const existingSet = aliasSetByConcept.get(concept.ID) || new Set();
    aliasSetByConcept.set(concept.ID, existingSet);
    const effectiveConceptNameLower = (conceptPatch.name || concept.name || '').toLowerCase();

    for (const rawAlias of candidateAliases) {
      const alias = String(rawAlias || '').trim().slice(0, 120);
      if (!alias || alias.length < 2) continue;
      const aliasLower = alias.toLowerCase();
      if (aliasLower === effectiveConceptNameLower) continue;
      if (existingSet.has(aliasLower)) continue;

      existingSet.add(aliasLower);
      aliasesInserted++;
      touchedConceptIds.add(concept.ID);

      if (commit) {
        await db.run(
          INSERT.into(ConceptAliases).entries({
            ID: cds.utils.uuid(),
            concept_ID: concept.ID,
            alias,
            aliasLower,
            source: 'NAMING_CENTER',
          }),
        );
      }
    }
  }

  // Refresh materialized aliasSearchBlob on touched concepts
  if (commit && touchedConceptIds.size > 0) {
    for (const conceptId of touchedConceptIds) {
      const aliasSet = aliasSetByConcept.get(conceptId);
      if (!aliasSet) continue;
      const blob = [...aliasSet].filter(Boolean).join(',').slice(0, 2000);
      await db.run(UPDATE(Concepts).set({ aliasSearchBlob: blob }).where({ ID: conceptId }));
    }
  }

  return {
    conceptsChecked: concepts.length,
    linkedCount,
    newlyLinkedCount,
    namesAlignedCount,
    descriptionsSeeded,
    aliasesInserted,
    dryRun: !commit,
  };
}

/**
 * Load static baseline terms from `hugo/data/glossary.yaml` so existing
 * non-SAP-brand protocol acronyms (e.g. OIDC, JWT, OAuth, PaaS) remain present.
 */
function loadStaticGlossaryBaseline() {
  try {
    const raw = readFileSync(STATIC_GLOSSARY_YAML, 'utf8');
    const parsed = yaml.load(raw);
    return parsed?.terms && typeof parsed.terms === 'object' ? parsed.terms : {};
  } catch {
    return {};
  }
}

/**
 * Build the public-safe `/build/glossary` payload merging `hugo/data/glossary.yaml`
 * with `NamingEntries` flagged `isGlossaryTerm = true` (or having an approved
 * abbreviation in the developer bundle).
 *
 * Strictly uses `projectPublicNamingEntry` so no author-only fields (`usageGuidance`,
 * `incorrectTermsRaw`, `brandUrl`, `ppmsNumber`) ever appear in the public feed.
 */
export async function buildGlossaryFeed({ db } = {}) {
  db = db || (await cds.connect.to('db'));
  const { NamingEntries, Concepts } = cds.entities('com.sap.developers.ims');

  const staticTerms = loadStaticGlossaryBaseline();
  const termsMap = new Map();

  for (const [key, val] of Object.entries(staticTerms)) {
    if (!val || typeof val !== 'object') continue;
    termsMap.set(key, {
      key,
      term: val.term || key,
      definition: val.definition || '',
      link: val.link || null,
      source: 'static',
    });
  }

  const dbRows = await db.run(
    SELECT.from(NamingEntries)
      .columns(
        'ID',
        'requestId',
        'slug',
        'canonicalName',
        'nameType',
        'productCategory',
        'approvedAbbreviation',
        'descriptors',
        'trademark',
        'definition',
        'formerlyKnownAs',
        'shortTooltip',
        'publicDocsUrl',
        'isGlossaryTerm',
        'isInLocalBundle',
        'concept_ID',
      )
      .where`isGlossaryTerm = true or (isInLocalBundle = true and approvedAbbreviation is not null and approvedAbbreviation != '')`,
  );

  const conceptIds = [...new Set(dbRows.map((r) => r.concept_ID).filter(Boolean))];
  const conceptSlugById = new Map();
  if (conceptIds.length > 0) {
    const cRows = await db.run(
      SELECT.from(Concepts)
        .columns('ID', 'slug', 'publishedAt', 'status')
        .where({ ID: { in: conceptIds }, status: 'ACTIVE' }),
    );
    for (const c of cRows) {
      if (c.publishedAt && c.slug) {
        conceptSlugById.set(c.ID, c.slug);
      }
    }
  }

  for (const raw of dbRows) {
    const pub = projectPublicNamingEntry(raw);
    const tooltip = pub.shortTooltip || (pub.definition ? pub.definition.split(/\n+/)[0].slice(0, 300) : null);
    if (!tooltip) continue;

    const conceptSlug = raw.concept_ID ? conceptSlugById.get(raw.concept_ID) : null;
    const link = pub.publicDocsUrl || (conceptSlug ? `/concepts/${conceptSlug}/` : null);

    // Trigger key: prefer approvedAbbreviation (if single token >= 3 chars) or canonicalName
    const primaryAbbr = pub.approvedAbbreviation
      ? pub.approvedAbbreviation.split(';')[0].trim()
      : null;
    const key = primaryAbbr && primaryAbbr.length >= 3 ? primaryAbbr : pub.canonicalName;
    if (!key) continue;

    // If static glossary already has a hand-crafted entry for this key and the DB
    // row wasn't explicitly pinned with `isGlossaryTerm = true`, keep the curated static link/definition
    if (termsMap.has(key) && !raw.isGlossaryTerm) continue;

    termsMap.set(key, {
      key,
      term: pub.canonicalName,
      definition: tooltip,
      link: link || termsMap.get(key)?.link || null,
      approvedAbbreviation: pub.approvedAbbreviation,
      formerlyKnownAs: pub.formerlyKnownAs,
      source: 'naming-center',
    });
  }

  const terms = {};
  for (const [k, v] of [...termsMap.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    terms[k] = {
      term: v.term,
      definition: v.definition,
      ...(v.link ? { link: v.link } : {}),
      ...(v.approvedAbbreviation ? { approvedAbbreviation: v.approvedAbbreviation } : {}),
      ...(v.formerlyKnownAs?.length ? { formerlyKnownAs: v.formerlyKnownAs } : {}),
    };
  }

  return {
    count: Object.keys(terms).length,
    terms,
  };
}
