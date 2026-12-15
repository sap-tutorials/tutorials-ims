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
    label: '#3480 SAP Portfolio Hierarchy (kg:partOfPortfolio+)',
    description:
      'Traverses transitive kg:partOfPortfolio+ chains across kg:Concept nodes to inspect SAP product portfolio lineage.',
    tag: '#3480 Naming',
    query: `PREFIX kg: <${NS.KG}>
PREFIX rdfs: <${NS.RDFS}>

# #3480 Transitive SAP portfolio hierarchy (filtered against umbrella denylist)
SELECT ?concept ?conceptLabel ?portfolio ?portfolioLabel
WHERE {
  ?concept kg:partOfPortfolio+ ?portfolio .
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
  if (compacted !== iri && !compacted.startsWith('http://') && !compacted.startsWith('https://')) {
    const colonIdx = compacted.indexOf(':');
    if (colonIdx > 0) {
      const pfx = compacted.slice(0, colonIdx);
      if (prefixes[pfx]) {
        usedPrefixes.set(pfx, prefixes[pfx]);
      }
      return compacted;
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

/**
 * Lightweight client-side detection of SPARQL 1.1 UPDATE statements so Admin mode
 * prompts for explicit confirmation before executing mutating operations.
 */
export function detectSparqlUpdate(query: string): boolean {
  if (!query || typeof query !== 'string') return false;
  // Strip single-line comments, triple-quoted strings, single/double strings, and <IRIs>
  const stripped = query
    .replace(/#[^\n]*/g, ' ')
    .replace(/"""[\s\S]*?"""/g, ' ')
    .replace(/'''[\s\S]*?'''/g, ' ')
    .replace(/"(?:[^"\\]|\\.)*"/g, ' ')
    .replace(/'(?:[^'\\]|\\.)*'/g, ' ')
    .replace(/<[^<>\s]*>/g, ' ');
  return /\b(?:INSERT|DELETE|CLEAR|DROP|CREATE|LOAD|COPY|MOVE|ADD|WITH)\b/i.test(stripped);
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
