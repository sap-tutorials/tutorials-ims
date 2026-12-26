import { compactIri, NS } from '@tutorials/ontology/constants.js';

export interface SparqlPreset {
  id: string;
  label: string;
  description: string;
  tag: '#3480 Naming' | 'TBox Schema' | 'SHACL' | 'CONSTRUCT';
  query: string;
}

export const SPARQL_PRESETS: readonly SparqlPreset[] = Object.freeze([
  {
    id: 'naming-synonyms',
    label: '#3480 SAP Naming Center Synonyms (kg:altLabel)',
    description:
      'Lists kg:Concept nodes with public-safe SAP Naming Center synonyms, abbreviations, and request IDs.',
    tag: '#3480 Naming',
    query: `PREFIX kg: <${NS.KG}>
PREFIX rdfs: <${NS.RDFS}>

# #3480 SAP Naming Center synonyms & approved abbreviations
SELECT ?concept ?label ?altLabel ?abbr ?requestId
WHERE {
  ?concept a kg:Concept .
  OPTIONAL { ?concept rdfs:label ?label }
  OPTIONAL { ?concept kg:altLabel ?altLabel }
  OPTIONAL { ?concept kg:approvedAbbreviation ?abbr }
  OPTIONAL { ?concept kg:namingRequestId ?requestId }
}
ORDER BY ?label
LIMIT 25`,
  },
  {
    id: 'portfolio-hierarchy',
    label: '#3480 SAP Portfolio Hierarchy (kg:partOfPortfolio)',
    description:
      'Traverses bounded 1-to-2 hop kg:partOfPortfolio chains across kg:Concept nodes to inspect SAP product portfolio lineage.',
    tag: '#3480 Naming',
    query: `PREFIX kg: <${NS.KG}>
PREFIX rdfs: <${NS.RDFS}>

# #3480 Bounded SAP portfolio hierarchy (filtered against umbrella denylist)
SELECT ?concept ?conceptLabel ?portfolio ?portfolioLabel
WHERE {
  ?concept (kg:partOfPortfolio/kg:partOfPortfolio?) ?portfolio .
  OPTIONAL { ?concept rdfs:label ?conceptLabel }
  OPTIONAL { ?portfolio rdfs:label ?portfolioLabel }
}
ORDER BY ?portfolioLabel ?conceptLabel
LIMIT 50`,
  },
  {
    id: 'product-concept-bridges',
    label: '#3480 Product-to-Concept Bridges (kg:canonicalConcept)',
    description:
      'Joins software-product taxonomy nodes (kg:Product) to their canonical ACTIVE kg:Concept via kg:canonicalConcept.',
    tag: '#3480 Naming',
    query: `PREFIX kg: <${NS.KG}>
PREFIX rdfs: <${NS.RDFS}>

# #3480 Product-to-Concept canonical naming bridges
SELECT ?product ?productLabel ?concept ?conceptLabel
WHERE {
  ?product kg:canonicalConcept ?concept .
  OPTIONAL { ?product rdfs:label ?productLabel }
  OPTIONAL { ?concept rdfs:label ?conceptLabel }
}
ORDER BY ?productLabel
LIMIT 50`,
  },
  {
    id: 'class-hierarchy',
    label: 'Ontology Class Hierarchy (owl:Class + rdfs:subClassOf)',
    description: 'Lists all declared OWL classes and their direct superclasses in the workspace TBox.',
    tag: 'TBox Schema',
    query: `PREFIX owl: <${NS.OWL}>
PREFIX rdfs: <${NS.RDFS}>

# TBox class inheritance hierarchy
SELECT ?class ?label ?superClass
WHERE {
  ?class a owl:Class .
  OPTIONAL { ?class rdfs:label ?label }
  OPTIONAL { ?class rdfs:subClassOf ?superClass }
}
ORDER BY ?class
LIMIT 50`,
  },
  {
    id: 'shacl-shapes',
    label: 'SHACL Property Shapes (sh:NodeShape + sh:property)',
    description:
      'Inspects SHACL PropertyShape cardinality (minCount/maxCount) and XSD datatype constraints on ontology classes.',
    tag: 'SHACL',
    query: `PREFIX sh: <${NS.SH}>

# SHACL NodeShape & PropertyShape constraint inventory
SELECT ?shape ?path ?datatype ?minCount ?maxCount
WHERE {
  ?shape a sh:NodeShape ;
         sh:property ?ps .
  ?ps sh:path ?path .
  OPTIONAL { ?ps sh:datatype ?datatype }
  OPTIONAL { ?ps sh:minCount ?minCount }
  OPTIONAL { ?ps sh:maxCount ?maxCount }
}
ORDER BY ?shape ?path
LIMIT 50`,
  },
  {
    id: 'construct-concept-subgraph',
    label: 'Construct Concept Subgraph (CONSTRUCT)',
    description:
      'Constructs an RDF subgraph of kg:Concept nodes, portfolio parents, and related concepts rendered as Turtle and Mini-Graph.',
    tag: 'CONSTRUCT',
    query: `PREFIX kg: <${NS.KG}>
PREFIX rdfs: <${NS.RDFS}>

# Construct a concept neighborhood subgraph (renders as Turtle + Mini-Graph)
CONSTRUCT {
  ?concept a kg:Concept ;
           rdfs:label ?label ;
           kg:partOfPortfolio ?portfolio ;
           kg:relatedTo ?related .
}
WHERE {
  ?concept a kg:Concept .
  OPTIONAL { ?concept rdfs:label ?label }
  OPTIONAL { ?concept kg:partOfPortfolio ?portfolio }
  OPTIONAL { ?concept kg:relatedTo ?related }
}
LIMIT 40`,
  },
]);

function formatSparqlTerm(
  iri: string,
  prefixes: Record<string, string>,
  usedPrefixes: Map<string, string>
): string {
  const compacted = compactIri(iri, prefixes);
  if (
    compacted !== iri &&
    !compacted.startsWith('<') &&
    !compacted.startsWith('http://') &&
    !compacted.startsWith('https://')
  ) {
    const colonIdx = compacted.indexOf(':');
    if (colonIdx > 0) {
      const pfx = compacted.slice(0, colonIdx);
      const local = compacted.slice(colonIdx + 1);
      if (prefixes[pfx] && local && !/[\/#\s<>"{}|^`\\]/.test(local)) {
        usedPrefixes.set(pfx, prefixes[pfx]);
        return compacted;
      }
    }
  }
  return `<${iri}>`;
}

function buildPrefixPrologue(usedPrefixes: Map<string, string>): string {
  const entries = [...usedPrefixes.entries()].sort(([a], [b]) => a.localeCompare(b));
  return entries.map(([pfx, ns]) => `PREFIX ${pfx}: <${ns}>`).join('\n');
}

/**
 * Generate a 1-click ready-to-run SPARQL 1.1 SELECT query for any owl:Class
 * from a Class Card or ClassInspectorPanel.
 */
export function generateClassSparqlQuery(
  classIri: string,
  prefixes: Record<string, string> = {}
): string {
  const usedPrefixes = new Map<string, string>();
  usedPrefixes.set('rdfs', prefixes.rdfs || NS.RDFS);
  const classTerm = formatSparqlTerm(classIri, prefixes, usedPrefixes);
  const hasKg = Boolean(prefixes.kg) || classIri.startsWith(NS.KG);
  if (hasKg) {
    usedPrefixes.set('kg', prefixes.kg || NS.KG);
  }

  const prologue = buildPrefixPrologue(usedPrefixes);
  const altLine = hasKg
    ? '\n  OPTIONAL { ?instance kg:altLabel ?altLabel }'
    : '';
  const selectVars = hasKg ? '?instance ?label ?altLabel' : '?instance ?label';

  return `${prologue}

# Sample instances of ${classTerm}
SELECT DISTINCT ${selectVars}
WHERE {
  ?instance a ${classTerm} .
  OPTIONAL { ?instance rdfs:label ?label }${altLine}
}
ORDER BY ?label
LIMIT 25`;
}

/**
 * Generate a 1-click ready-to-run SPARQL 1.1 SELECT query for any owl:ObjectProperty
 * edge from ObjectPropertyInspectorPanel.
 */
export function generateEdgeSparqlQuery(
  propIri: string,
  domains: string[] = [],
  ranges: string[] = [],
  prefixes: Record<string, string> = {}
): string {
  const usedPrefixes = new Map<string, string>();
  usedPrefixes.set('rdfs', prefixes.rdfs || NS.RDFS);
  const propTerm = formatSparqlTerm(propIri, prefixes, usedPrefixes);

  const domainHint =
    domains.length > 0
      ? domains.map((d) => compactIri(d, prefixes)).join(' | ')
      : 'owl:Thing';
  const rangeHint =
    ranges.length > 0
      ? ranges.map((r) => compactIri(r, prefixes)).join(' | ')
      : 'owl:Thing';

  const prologue = buildPrefixPrologue(usedPrefixes);
  return `${prologue}

# Instances linked by ${propTerm} (${domainHint} -> ${rangeHint})
SELECT DISTINCT ?subject ?subjectLabel ?object ?objectLabel
WHERE {
  ?subject ${propTerm} ?object .
  OPTIONAL { ?subject rdfs:label ?subjectLabel }
  OPTIONAL { ?object rdfs:label ?objectLabel }
}
ORDER BY ?subjectLabel ?objectLabel
LIMIT 25`;
}

export type SparqlQueryKind =
  | 'SELECT'
  | 'ASK'
  | 'CONSTRUCT'
  | 'DESCRIBE'
  | 'UPDATE'
  | 'UNKNOWN';

const SPARQL_UPDATE_KEYWORDS = new Set([
  'INSERT',
  'DELETE',
  'LOAD',
  'CLEAR',
  'DROP',
  'CREATE',
  'ADD',
  'MOVE',
  'COPY',
  'WITH',
]);

/**
 * Single-pass SPARQL 1.1 lexer that strips string literals (triple- and single-quoted),
 * replaces bracketed IRIs `<...>` with `<IRI>`, and strips `#` line comments ONLY outside
 * strings and IRIs so `#` inside `<http://www.w3.org/2000/01/rdf-schema#>` or `"C#"`
 * is never mistaken for a comment.
 */
export function stripSparqlNonCodeTokens(query: string): string {
  if (!query || typeof query !== 'string') return '';
  const out: string[] = [];
  const len = query.length;
  let i = 0;

  while (i < len) {
    const ch = query[i];

    // 1. Triple-quoted strings ("""...""" or '''...''')
    if (
      (ch === '"' && query[i + 1] === '"' && query[i + 2] === '"') ||
      (ch === "'" && query[i + 1] === "'" && query[i + 2] === "'")
    ) {
      const q = ch;
      i += 3;
      while (i < len) {
        if (query[i] === '\\') {
          i += 2;
          continue;
        }
        if (query[i] === q && query[i + 1] === q && query[i + 2] === q) {
          i += 3;
          break;
        }
        i++;
      }
      out.push(' ');
      continue;
    }

    // 2. Single-line quoted strings ("..." or '...')
    if (ch === '"' || ch === "'") {
      const q = ch;
      i += 1;
      while (i < len && query[i] !== '\n' && query[i] !== '\r') {
        if (query[i] === '\\') {
          i += 2;
          continue;
        }
        if (query[i] === q) {
          i += 1;
          break;
        }
        i++;
      }
      out.push(' ');
      continue;
    }

    // 3. Bracketed IRIREF <...> (distinguished from comparison `<` operator by checking
    //    that no whitespace or disallowed IRIREF char appears before closing `>`)
    if (ch === '<') {
      let j = i + 1;
      let isIri = false;
      while (j < len) {
        const c = query[j];
        if (c === '>') {
          isIri = j > i + 1;
          break;
        }
        if (/[\s<>"{}|^`\\]/.test(c)) {
          break;
        }
        j++;
      }
      if (isIri) {
        i = j + 1;
        out.push(' <IRI> ');
        continue;
      }
    }

    // 4. Line comment `#...` (only reached outside strings and IRIs)
    if (ch === '#') {
      while (i < len && query[i] !== '\n') {
        i++;
      }
      out.push('\n');
      continue;
    }

    out.push(ch);
    i++;
  }

  return out.join('');
}

/**
 * Classify a SPARQL 1.1 query/update string accurately after skipping BASE/PREFIX
 * prologue declarations. Never matches variables (`?add`, `$load`) or CURIE local
 * names (`kg:create`), and inspects top-level `;` compound statement boundaries
 * for SPARQL Update scripts.
 */
export function classifySparqlQuery(query: string): SparqlQueryKind {
  const stripped = stripSparqlNonCodeTokens(query);
  let pos = 0;
  const len = stripped.length;

  const skipWs = () => {
    while (pos < len && /\s/.test(stripped[pos])) pos++;
  };

  // Skip leading BASE <IRI> and PREFIX pfx: <IRI> prologue clauses
  while (pos < len) {
    skipWs();
    const rest = stripped.slice(pos);
    const baseMatch = /^BASE\s+<IRI>/i.exec(rest);
    if (baseMatch) {
      pos += baseMatch[0].length;
      continue;
    }
    const prefixMatch = /^PREFIX\s+[A-Za-z0-9._-]*:\s*<IRI>/i.exec(rest);
    if (prefixMatch) {
      pos += prefixMatch[0].length;
      continue;
    }
    break;
  }

  skipWs();
  if (pos >= len) return 'UNKNOWN';

  // Ensure the leading token is not a variable (?x / $x) or prefixed local name (:x)
  const firstMatch = /^([A-Za-z]+)\b/.exec(stripped.slice(pos));
  let primary: SparqlQueryKind = 'UNKNOWN';
  if (firstMatch) {
    const kw = firstMatch[1].toUpperCase();
    if (kw === 'SELECT' || kw === 'ASK' || kw === 'CONSTRUCT' || kw === 'DESCRIBE') {
      primary = kw;
    } else if (SPARQL_UPDATE_KEYWORDS.has(kw)) {
      return 'UPDATE';
    }
  }

  // Scan top-level (brace-depth 0) statement boundaries separated by `;` in case
  // of a compound SPARQL 1.1 Update script (e.g. `PREFIX ... ; INSERT ...`).
  let depth = 0;
  for (let i = pos; i < len; i++) {
    const ch = stripped[i];
    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1);
    } else if (ch === ';' && depth === 0) {
      let j = i + 1;
      while (j < len && /\s/.test(stripped[j])) j++;
      // Skip optional prologue before subsequent update statement
      while (j < len) {
        const sub = stripped.slice(j);
        const bm = /^BASE\s+<IRI>\s*/i.exec(sub);
        if (bm) {
          j += bm[0].length;
          continue;
        }
        const pm = /^PREFIX\s+[A-Za-z0-9._-]*:\s*<IRI>\s*/i.exec(sub);
        if (pm) {
          j += pm[0].length;
          continue;
        }
        break;
      }
      const nextWord = /^([A-Za-z]+)\b/.exec(stripped.slice(j));
      if (nextWord && SPARQL_UPDATE_KEYWORDS.has(nextWord[1].toUpperCase())) {
        return 'UPDATE';
      }
    }
  }

  return primary;
}

/**
 * Client-side detection of SPARQL 1.1 UPDATE statements so Admin mode prompts
 * for explicit confirmation before executing mutating operations.
 */
export function detectSparqlUpdate(query: string): boolean {
  return classifySparqlQuery(query) === 'UPDATE';
}

/**
 * Parse CAP `OntologySparqlResponse.rows` (each entry is a JSON-stringified array
 * of column values) into a typed 2D string table.
 */
export function parseSparqlRows(rows: string[] | null | undefined): string[][] {
  if (!Array.isArray(rows)) return [];
  return rows.map((raw) => {
    if (typeof raw !== 'string') return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map((cell) => (cell == null ? '' : String(cell))) : [String(parsed)];
    } catch {
      return [raw];
    }
  });
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function formatResultsAsCsv(columns: string[], rows: string[][]): string {
  const header = columns.map(escapeCsvCell).join(',');
  const body = rows.map((r) => columns.map((_, idx) => escapeCsvCell(r[idx] ?? '')).join(','));
  return [header, ...body].join('\n');
}

export function formatResultsAsJson(columns: string[], rows: string[][]): string {
  const objects = rows.map((r) => {
    const obj: Record<string, string> = {};
    columns.forEach((col, idx) => {
      obj[col] = r[idx] ?? '';
    });
    return obj;
  });
  return JSON.stringify(objects, null, 2);
}
