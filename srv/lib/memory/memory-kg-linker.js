// srv/lib/memory/memory-kg-linker.js
//
// Zero-AI-Core-call deterministic Knowledge Graph concept linker (#3476).
// Matches normalized developer memory statements against active KG Concepts
// (`Concepts.name`, `Concepts.slug`) and `ConceptAliases.aliasLower`.
//
// Obeys #2810: no Node -> AI Core embedding calls on write; cached in-process
// for 5 minutes and completely fail-open (returns null on error or no match).

import cds from '@sap/cds';

const LOG = cds.log('joule-memory');
const CACHE_TTL_MS = 5 * 60 * 1000;
const EMPTY_TTL_MS = 5 * 1000;

const _state = (globalThis[Symbol.for('ims.memoryKgLinker.state')] ??= {
  entries: null, // Array<{ term: string, conceptId: string, slug: string, name: string }>
  expiresAt: 0,
});

export function _resetKgLinkerCacheForTest() {
  _state.entries = null;
  _state.expiresAt = 0;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function loadConceptMatchers() {
  const now = Date.now();
  if (_state.entries && now < _state.expiresAt) return _state.entries;

  try {
    const { Concepts, ConceptAliases } = cds.entities('com.sap.developers.ims');
    if (!Concepts) return [];

    // Mirror published-concepts-query.js gate (db/knowledge-graph.cds:40):
    // only link ACTIVE, published concepts that have a live /concepts/<slug>/ page.
    const concepts = await SELECT.from(Concepts)
      .columns('ID', 'slug', 'name')
      .where({ status: 'ACTIVE', publishedAt: { '!=': null } });

    const byTerm = new Map();
    const byId = new Map();
    const addMatcher = (rawTerm, concept) => {
      if (!rawTerm || !concept?.ID) return;
      const term = String(rawTerm).trim().toLowerCase();
      // Skip 1-2 char terms except unambiguous SAP acronyms like 'ai' (still require >=3 generally; 'cap','ui5','btp','rap','bas','adt','cds','sql' are all >=3)
      if (term.length < 3) return;
      if (!byTerm.has(term)) {
        byTerm.set(term, {
          term,
          conceptId: concept.ID,
          slug: concept.slug,
          name: concept.name,
        });
      }
    };

    for (const c of concepts || []) {
      byId.set(c.ID, c);
      addMatcher(c.name, c);
      if (c.slug) {
        addMatcher(c.slug, c);
        addMatcher(c.slug.replace(/-/g, ' '), c);
      }
    }

    if (ConceptAliases && byId.size > 0) {
      try {
        const aliases = await SELECT.from(ConceptAliases).columns('concept_ID', 'aliasLower', 'alias');
        for (const a of aliases || []) {
          const concept = byId.get(a.concept_ID);
          if (concept) addMatcher(a.aliasLower || a.alias, concept);
        }
      } catch (err) {
        LOG.debug('ConceptAliases read skipped in memory-kg-linker:', err?.message);
      }
    }

    // Longest-match-first ensures "SAP Cloud Application Programming Model" or
    // "ABAP Cloud" beats a shorter generic token like "ABAP" or "Cloud".
    const sorted = [...byTerm.values()].sort((a, b) => b.term.length - a.term.length);
    _state.entries = sorted;
    _state.expiresAt = now + (sorted.length > 0 ? CACHE_TTL_MS : EMPTY_TTL_MS);
    return sorted;
  } catch (err) {
    LOG.warn('memory-kg-linker load failed (fail-open):', err?.message);
    return [];
  }
}

/**
 * Find the strongest matching active KG Concept for a memory fact.
 * @param {string} content
 * @returns {Promise<{ conceptId: string, slug: string, name: string } | null>}
 */
export async function linkMemoryToConcept(content) {
  if (typeof content !== 'string' || !content.trim()) return null;
  const matchers = await loadConceptMatchers();
  if (!matchers.length) return null;

  const lower = content.toLowerCase();
  for (const m of matchers) {
    if (!lower.includes(m.term)) continue;
    const re = new RegExp(`(^|[^a-z0-9])${escapeRegExp(m.term)}($|[^a-z0-9])`, 'i');
    if (re.test(lower)) {
      return { conceptId: m.conceptId, slug: m.slug, name: m.name };
    }
  }
  return null;
}
