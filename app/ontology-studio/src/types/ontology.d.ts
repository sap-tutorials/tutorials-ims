declare module 'monaco-editor/esm/vs/editor/edcore.main.js' {
  export * from 'monaco-editor';
}

declare module 'n3' {
  export interface Term {
    termType: string;
    value: string;
    language?: string;
    datatype?: { value: string };
  }
  export interface Quad {
    subject: Term;
    predicate: Term;
    object: Term;
    graph: Term;
  }
  export class Store {
    constructor(quads?: Quad[]);
    readonly size: number;
    getQuads(
      subject: Term | null,
      predicate: Term | null,
      object: Term | null,
      graph: Term | null
    ): Quad[];
    addQuad(quad: Quad): void;
    addQuads(quads: Quad[]): void;
    removeQuad(quad: Quad): void;
  }
}

declare module '@tutorials/ontology/constants.js' {
  export const NS: Readonly<Record<string, string>>;
  export const DEFAULT_PREFIXES: Readonly<Record<string, string>>;
  export const CORE_ONTOLOGY_IRI: string;
  export const PORTAL_ABOX_GRAPH_IRI: string;
  export const KNOWN_DATATYPES: ReadonlySet<string>;
  export const IRI_RE: RegExp;
  export const PN_PREFIX_RE: RegExp;
  export function validatePrefixesMap(prefixes: Record<string, string>): Record<string, string>;
  export function compactIri(iri: string, prefixes?: Record<string, string>): string;
  export function expandIri(value: string, prefixes?: Record<string, string>): string;
}

declare module '@tutorials/ontology/rdf-model.js' {
  import type { Store } from 'n3';

  export interface ParseError {
    message: string;
    line: number;
    column: number;
  }

  export interface ParsedOntologyModel {
    store: Store;
    prefixes: Record<string, string>;
    headerComments: string[];
    parseError: ParseError | null;
  }

  export interface ShaclPropertyInfo {
    path: string;
    pathCurie: string;
    name: string | null;
    description: string | null;
    datatype: string | null;
    datatypeCurie: string | null;
    classIri: string | null;
    classCurie: string | null;
    minCount: number | null;
    maxCount: number | null;
    pattern: string | null;
    inValues: string[];
    order: number | null;
  }

  export interface ClassPropertyInfo extends ShaclPropertyInfo {
    label: string;
    comment: string;
    inheritedFrom?: string;
    inheritedFromCurie?: string;
  }

  export interface OntologyClassInfo {
    iri: string;
    curie: string;
    label: string;
    comment: string;
    isAbstract: boolean;
    isNodeShape: boolean;
    isExternal: boolean;
    superClasses: string[];
    equivalentClasses: string[];
    disjointClasses: string[];
    shaclProperties: ShaclPropertyInfo[];
    properties: ClassPropertyInfo[];
  }

  export interface ObjectPropertyInfo {
    iri: string;
    curie: string;
    label: string;
    comment: string;
    domains: string[];
    ranges: string[];
    superProperties: string[];
    inverseOf: string | null;
    isSymmetric: boolean;
    isTransitive: boolean;
    isFunctional: boolean;
  }

  export interface DatatypePropertyInfo {
    iri: string;
    curie: string;
    label: string;
    comment: string;
    domains: string[];
    ranges: string[];
    superProperties: string[];
    isFunctional: boolean;
  }

  export interface ShaclShapeInfo {
    iri: string;
    curie: string;
    targetClasses: string[];
    properties: ShaclPropertyInfo[];
  }

  export interface ModelStats {
    classCount: number;
    objectPropertyCount: number;
    datatypePropertyCount: number;
    propertyCount: number;
    shaclShapeCount: number;
    tripleCount: number;
  }

  export function extractHeaderComments(turtleSource: string): string[];
  export function parseTurtleToModel(turtleSource: string): ParsedOntologyModel;
  export function extractShaclShapes(store: Store, prefixes?: Record<string, string>): ShaclShapeInfo[];
  export function extractDatatypeProperties(store: Store, prefixes?: Record<string, string>): DatatypePropertyInfo[];
  export function extractObjectProperties(store: Store, prefixes?: Record<string, string>): ObjectPropertyInfo[];
  export function extractClasses(
    store: Store,
    prefixes?: Record<string, string>,
    opts?: { defaultNamespace?: string }
  ): OntologyClassInfo[];
  export function getInheritedProperties(
    store: Store,
    classIri: string,
    prefixes?: Record<string, string>
  ): { own: ClassPropertyInfo[]; inherited: ClassPropertyInfo[] };
  export function applySemanticCommand(
    store: Store,
    prefixes: Record<string, string>,
    command: Record<string, unknown>
  ): { store: Store; prefixes: Record<string, string>; mutated: boolean };
  export function computeModelStats(store: Store): ModelStats;
}

declare module '@tutorials/ontology/turtle-serializer.js' {
  import type { Store } from 'n3';

  export function serializeTurtle(
    store: Store,
    opts?: { prefixes?: Record<string, string>; headerComments?: string[] }
  ): string;
  export function serializeNTriples(store: Store, opts?: { skolemBaseIri?: string | null }): string;
}

declare module '@tutorials/ontology/format-converters.js' {
  import type { Store } from 'n3';

  export type RdfFormat = 'ttl' | 'nt' | 'jsonld' | 'owl';
  export function normalizeFormat(fmt: string): RdfFormat;
  export function parseRdfFormat(
    input: string,
    format: string
  ): { store: Store; prefixes: Record<string, string>; headerComments: string[] };
  export function serializeRdfFormat(
    store: Store,
    format: string,
    opts?: { prefixes?: Record<string, string>; headerComments?: string[] }
  ): string;
  export function convertRdfFormat(
    input: string,
    fromFormat: string,
    toFormat: string,
    opts?: { prefixes?: Record<string, string>; headerComments?: string[] }
  ): string;
}

declare module '@tutorials/ontology/validator.js' {
  import type { Store } from 'n3';

  export type DiagnosticSeverity = 'error' | 'warning' | 'info';

  export interface OntologyDiagnostic {
    code: string;
    severity: DiagnosticSeverity;
    subjectIri: string | null;
    predicateIri: string | null;
    message: string;
    line: number;
    column: number;
    quickFix: string | null;
  }

  export interface ValidationResult {
    valid: boolean;
    errors: OntologyDiagnostic[];
    warnings: OntologyDiagnostic[];
    infos: OntologyDiagnostic[];
  }

  export function validateOntology(opts?: {
    store?: Store | null;
    prefixes?: Record<string, string>;
    turtleSource?: string | null;
    defaultNamespace?: string;
  }): ValidationResult;
}
