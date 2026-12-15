import { create } from 'zustand';
import { Store } from 'n3';
import {
  DEFAULT_PREFIXES,
  NS,
  validatePrefixesMap,
} from '@tutorials/ontology/constants.js';
import {
  parseTurtleToModel,
  extractClasses,
  extractObjectProperties,
  extractDatatypeProperties,
  extractShaclShapes,
  computeModelStats,
  applySemanticCommand,
  type ParseError,
  type OntologyClassInfo,
  type ObjectPropertyInfo,
  type DatatypePropertyInfo,
  type ShaclShapeInfo,
  type ModelStats,
} from '@tutorials/ontology/rdf-model.js';
import { serializeTurtle } from '@tutorials/ontology/turtle-serializer.js';
import {
  convertRdfFormat,
  serializeRdfFormat,
  type RdfFormat,
} from '@tutorials/ontology/format-converters.js';
import {
  validateOntology,
  type ValidationResult,
} from '@tutorials/ontology/validator.js';
import {
  fetchOntologySession,
  fetchOntologyWorkspaces,
  fetchOntologyBundle,
  saveOntologyRevisionApi,
  rollbackOntologyRevisionApi,
  saveOntologyDiagramApi,
  upsertTableMappingApi,
  deleteTableMappingApi,
  type OntologySessionInfo,
  type OntologyWorkspaceSummary,
  type OntologyDiagramDto,
  type OntologyTableMappingDto,
  type OntologyBundle,
  type UpsertTableMappingParams,
} from '../api/ontology-api';
import {
  loadSandboxRecord,
  saveSandboxRecord,
  deleteSandboxRecord,
  type LayoutEntry,
} from '../lib/sandbox-db';
import {
  computeOneHopNeighbors,
  computeTransitiveSubclasses,
  computeVisibleClassIris,
  hasFiniteCoordinates,
  placeNewClassesNearNeighbors,
  resolveActiveDiagram,
} from '../lib/graph-projection';
import type { LayoutAlgorithm } from '../lib/layout-client';

export type OntologyStudioMode = 'public' | 'sandbox' | 'admin';
export type MutationOrigin = 'load' | 'ui' | 'code' | 'sandbox' | 'import' | null;

export interface LensViewport {
  x?: number;
  y?: number;
  zoom?: number;
  visibleIris?: string[];
}

export interface StudioNotice {
  design: 'Positive' | 'Information' | 'Critical' | 'Negative';
  text: string;
}

export interface OntologyStoreState {
  // Core bi-directional sync contract (#3473 §7.2 — shared with PR 3 Canvas ↔ Monaco)
  quadStore: Store;
  turtleSource: string;
  prefixes: Record<string, string>;
  headerComments: string[];
  layoutMap: Record<string, LayoutEntry>;
  rev: number;
  lastOrigin: MutationOrigin;
  parseError: ParseError | null;
  diagnostics: ValidationResult;
  mode: OntologyStudioMode;
  activeLensKey: string;
  selectedIri: string | null;
  inspectorOpen: boolean;
  layoutAlgorithm: LayoutAlgorithm;
  expandedIris: string[];
  layoutDirty: boolean;
  isSavingLayout: boolean;

  // Derived semantic projections (recomputed on valid store updates)
  classes: OntologyClassInfo[];
  objectProperties: ObjectPropertyInfo[];
  datatypeProperties: DatatypePropertyInfo[];
  shaclShapes: ShaclShapeInfo[];
  stats: ModelStats;

  // Session, workspace, and bundle metadata
  session: OntologySessionInfo;
  workspaces: OntologyWorkspaceSummary[];
  activeSlug: string;
  workspace: OntologyWorkspaceSummary | null;
  revisionNumber: number;
  lastCommitMessage: string;
  diagrams: OntologyDiagramDto[];
  tableMappings: OntologyTableMappingDto[];
  isDirty: boolean;
  isLoading: boolean;
  isSaving: boolean;
  loadError: string | null;
  sandboxUpdatedAt: string | null;
  notice: StudioNotice | null;
  revealLineRequest: { line: number; column: number; nonce: number } | null;
  focusIriRequest: { iri: string; nonce: number } | null;
  sparqlQueryRequest: { query: string; label?: string; nonce: number } | null;

  // Actions
  bootstrap: (initialSlug?: string) => Promise<void>;
  selectWorkspace: (slug: string) => Promise<void>;
  selectLens: (lensKey: string) => void;
  setSelectedIri: (iri: string | null) => void;
  setInspectorOpen: (open: boolean) => void;
  toggleInspector: () => void;
  setLayoutAlgorithm: (algorithm: LayoutAlgorithm) => void;
  applyCodeEdit: (
    nextTurtle: string,
    externalValidation?: { parseError: ParseError | null; diagnostics: ValidationResult },
    expectedRev?: number
  ) => void;
  applyCommand: (command: Record<string, unknown>) => boolean;
  updatePrefixes: (nextPrefixes: Record<string, string>) => void;
  updateLayoutEntry: (iri: string, entry: LayoutEntry) => void;
  batchUpdateLayout: (
    updates: Record<string, LayoutEntry>,
    opts?: { markDirty?: boolean }
  ) => void;
  toggleNodePin: (iri: string, fallbackPos?: { x: number; y: number }) => void;
  toggleNodeCollapsed: (iri: string, fallbackPos?: { x: number; y: number }) => void;
  toggleNodeShowInherited: (iri: string, fallbackPos?: { x: number; y: number }) => void;
  expandNeighbors: (classIri: string) => number;
  expandSubclasses: (classIri: string) => number;
  revealIrisInView: (iris: string[]) => void;
  resetLensFilter: () => void;
  requestFocusIri: (iri: string) => void;
  saveDiagramLayout: (viewport?: { x: number; y: number; zoom: number }) => Promise<boolean>;
  forkToSandbox: () => Promise<void>;
  exitSandbox: () => Promise<void>;
  saveAdminRevision: (commitMessage: string) => Promise<boolean>;
  rollbackToRevision: (revisionNumber: number) => Promise<boolean>;
  upsertTableMapping: (
    params: Omit<UpsertTableMappingParams, 'slug'>
  ) => Promise<OntologyTableMappingDto | null>;
  deleteTableMapping: (mappingId: string) => Promise<boolean>;
  importRdf: (rawContent: string, fromFormat: RdfFormat) => Promise<void>;
  exportRdf: (toFormat: RdfFormat) => string;
  requestRevealLine: (line: number, column?: number) => void;
  requestSparqlQuery: (query: string, label?: string) => void;
  clearSparqlQueryRequest: () => void;
  clearNotice: () => void;
  resetForTests: () => void;
}

const EMPTY_DIAGNOSTICS: ValidationResult = {
  valid: true,
  errors: [],
  warnings: [],
  infos: [],
};

const EMPTY_STATS: ModelStats = {
  classCount: 0,
  objectPropertyCount: 0,
  datatypePropertyCount: 0,
  propertyCount: 0,
  shaclShapeCount: 0,
  tripleCount: 0,
};

// Monotonic request token so out-of-order bootstrap / selectWorkspace responses
// never overwrite a newer user selection.
let activeLoadToken = 0;

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

export function parseLensViewport(diagram: OntologyDiagramDto | undefined): LensViewport {
  return safeJsonParse<LensViewport>(diagram?.viewportJson, {});
}

function parseDiagramPositions(diagram: OntologyDiagramDto | undefined): Record<string, LayoutEntry> {
  return safeJsonParse<Record<string, LayoutEntry>>(diagram?.positionsJson, {});
}

const MAX_SAFE_VIEWPORT_JSON_LEN = 1950;

/**
 * Remove stale IRIs from `layoutMap` and `expandedIris` when classes are deleted
 * or renamed via Turtle code edits / DELETE_CLASS commands (#3473 PR 3).
 */
export function pruneLayoutAndExpanded(
  layoutMap: Record<string, LayoutEntry>,
  expandedIris: string[],
  classes: OntologyClassInfo[]
): { layoutMap: Record<string, LayoutEntry>; expandedIris: string[] } {
  const validIris = new Set(classes.map((c) => c.iri));
  const nextLayout: Record<string, LayoutEntry> = {};
  for (const [iri, entry] of Object.entries(layoutMap)) {
    if (validIris.has(iri)) {
      nextLayout[iri] = entry;
    }
  }
  const nextExpanded = expandedIris.filter((iri) => validIris.has(iri));
  return { layoutMap: nextLayout, expandedIris: nextExpanded };
}

/**
 * Serialize `viewportJson` safely within CAP's 2000-char String limit (`1950` cap).
 * If merging extra `visibleIris` exceeds the cap, trims trailing additions cleanly.
 */
export function serializeSafeViewportJson(viewport: LensViewport): string {
  const candidate: LensViewport = { ...viewport };
  let serialized = JSON.stringify(candidate);
  if (serialized.length <= MAX_SAFE_VIEWPORT_JSON_LEN) {
    return serialized;
  }
  if (Array.isArray(candidate.visibleIris)) {
    const trimmed = [...candidate.visibleIris];
    while (trimmed.length > 0) {
      trimmed.pop();
      serialized = JSON.stringify({ ...candidate, visibleIris: trimmed });
      if (serialized.length <= MAX_SAFE_VIEWPORT_JSON_LEN) {
        return serialized;
      }
    }
    const withoutVisible: LensViewport = { ...candidate };
    delete withoutVisible.visibleIris;
    return JSON.stringify(withoutVisible);
  }
  return serialized.slice(0, MAX_SAFE_VIEWPORT_JSON_LEN);
}

/**
 * Rewrite ONLY the `@prefix` / `PREFIX` header declarations in raw Turtle text
 * while preserving leading `#` comments and the entire body verbatim.
 * Used when `updatePrefixes` is called while the buffer has a syntax error
 * (e.g. fixing `RDF_UNDECLARED_PREFIX`) so in-progress user edits are never lost.
 */
export function rewriteTurtlePrefixHeader(
  turtleSource: string,
  safePrefixes: Record<string, string>
): string {
  const lines = turtleSource.replace(/\r\n/g, '\n').split('\n');
  const leadingComments: string[] = [];
  let idx = 0;
  while (idx < lines.length) {
    const trimmed = lines[idx].trim();
    if (trimmed.startsWith('#') || (trimmed === '' && leadingComments.length > 0)) {
      leadingComments.push(lines[idx]);
      idx++;
    } else if (trimmed === '') {
      idx++;
    } else {
      break;
    }
  }
  while (leadingComments.length > 0 && leadingComments[leadingComments.length - 1].trim() === '') {
    leadingComments.pop();
  }

  // Strip existing top-level @prefix / PREFIX lines from the remaining body
  const prefixLineRx = /^\s*(?:@prefix|PREFIX)\s+[A-Za-z0-9._-]*:\s*<[^>]+>\s*\.?\s*$/i;
  const bodyLines = lines.slice(idx).filter((l) => !prefixLineRx.test(l));
  while (bodyLines.length > 0 && bodyLines[0].trim() === '') {
    bodyLines.shift();
  }

  const prefixEntries = Object.entries(safePrefixes);
  const maxLen = prefixEntries.length > 0 ? Math.max(...prefixEntries.map(([k]) => k.length)) : 0;
  const formattedPrefixes = prefixEntries.map(([k, ns]) => {
    const pad = ' '.repeat(Math.max(1, maxLen - k.length + 1));
    return `@prefix ${k}:${pad}<${ns}> .`;
  });

  const sections: string[] = [];
  if (leadingComments.length > 0) sections.push(leadingComments.join('\n'));
  if (formattedPrefixes.length > 0) sections.push(formattedPrefixes.join('\n'));
  if (bodyLines.length > 0) sections.push(bodyLines.join('\n'));

  return sections.join('\n\n').replace(/\n+$/, '\n');
}

function projectModel(
  store: Store,
  prefixes: Record<string, string>,
  defaultNamespace: string
) {
  return {
    classes: extractClasses(store, prefixes, { defaultNamespace }),
    objectProperties: extractObjectProperties(store, prefixes),
    datatypeProperties: extractDatatypeProperties(store, prefixes),
    shaclShapes: extractShaclShapes(store, prefixes),
    stats: computeModelStats(store),
  };
}

function normalizeLayoutAlgorithm(raw: string | null | undefined): LayoutAlgorithm {
  return raw === 'd3-force' ? 'd3-force' : 'elk-layered';
}

function createInitialState() {
  return {
    quadStore: new Store(),
    turtleSource: '',
    prefixes: { ...DEFAULT_PREFIXES },
    headerComments: [] as string[],
    layoutMap: {} as Record<string, LayoutEntry>,
    rev: 0,
    lastOrigin: null as MutationOrigin,
    parseError: null as ParseError | null,
    diagnostics: EMPTY_DIAGNOSTICS,
    mode: 'public' as OntologyStudioMode,
    activeLensKey: 'full',
    selectedIri: null as string | null,
    inspectorOpen: false,
    layoutAlgorithm: 'elk-layered' as LayoutAlgorithm,
    expandedIris: [] as string[],
    layoutDirty: false,
    isSavingLayout: false,
    classes: [] as OntologyClassInfo[],
    objectProperties: [] as ObjectPropertyInfo[],
    datatypeProperties: [] as DatatypePropertyInfo[],
    shaclShapes: [] as ShaclShapeInfo[],
    stats: EMPTY_STATS,
    session: { authenticated: false, canEditOntology: false, userId: null },
    workspaces: [] as OntologyWorkspaceSummary[],
    activeSlug: 'core',
    workspace: null as OntologyWorkspaceSummary | null,
    revisionNumber: 1,
    lastCommitMessage: '',
    diagrams: [] as OntologyDiagramDto[],
    tableMappings: [] as OntologyTableMappingDto[],
    isDirty: false,
    isLoading: false,
    isSaving: false,
    loadError: null as string | null,
    sandboxUpdatedAt: null as string | null,
    notice: null as StudioNotice | null,
    revealLineRequest: null as { line: number; column: number; nonce: number } | null,
    focusIriRequest: null as { iri: string; nonce: number } | null,
    sparqlQueryRequest: null as { query: string; label?: string; nonce: number } | null,
  };
}

async function hydrateFromBundle(
  bundle: OntologyBundle,
  session: OntologySessionInfo,
  loadToken: number,
  set: (partial: Partial<OntologyStoreState>) => void,
  get: () => OntologyStoreState
) {
  const defaultNs = bundle.workspace.defaultNamespace || NS.KG;
  const diagrams = [...(bundle.diagrams || [])].sort(
    (a, b) => (a.sortOrder ?? 100) - (b.sortOrder ?? 100)
  );
  const defaultDiagram = diagrams.find((d) => d.isDefault) || diagrams[0];

  // Check if an anonymous user already has a Local Sandbox fork in IndexedDB
  const existingSandbox = !session.canEditOntology
    ? await loadSandboxRecord(bundle.workspace.slug)
    : null;

  // Guard against stale async completion after another workspace load started
  if (loadToken !== activeLoadToken) return;

  const effectiveTurtle = existingSandbox ? existingSandbox.turtleSource : bundle.turtleSource;
  const parsed = parseTurtleToModel(effectiveTurtle);
  const bundlePrefixes = safeJsonParse<Record<string, string>>(bundle.workspace.prefixesJson, {});
  const mergedPrefixes =
    existingSandbox?.prefixes && Object.keys(existingSandbox.prefixes).length > 0
      ? { ...existingSandbox.prefixes }
      : Object.keys(parsed.prefixes).length > 0
        ? { ...parsed.prefixes }
        : Object.keys(bundlePrefixes).length > 0
          ? bundlePrefixes
          : { ...DEFAULT_PREFIXES };

  const diagnostics = parsed.parseError
    ? validateOntology({ turtleSource: effectiveTurtle, defaultNamespace: defaultNs })
    : validateOntology({
        store: parsed.store,
        prefixes: mergedPrefixes,
        turtleSource: effectiveTurtle,
        defaultNamespace: defaultNs,
      });

  const projections = projectModel(parsed.store, mergedPrefixes, defaultNs);
  const activeLensKey = existingSandbox?.activeLensKey || defaultDiagram?.lensKey || 'full';
  const activeDiagram = diagrams.find((d) => d.lensKey === activeLensKey) || defaultDiagram;
  const layoutMap = existingSandbox?.layoutMap
    ? { ...existingSandbox.layoutMap }
    : parseDiagramPositions(activeDiagram);

  const mode: OntologyStudioMode = session.canEditOntology
    ? 'admin'
    : existingSandbox
      ? 'sandbox'
      : 'public';

  let notice: StudioNotice | null = null;
  if (existingSandbox) {
    const isStaleSandbox =
      typeof existingSandbox.baseRevisionNumber === 'number' &&
      existingSandbox.baseRevisionNumber < bundle.revisionNumber;
    notice = isStaleSandbox
      ? {
          design: 'Critical',
          text: `Restored Local Sandbox for "${bundle.workspace.slug}" forked from v${existingSandbox.baseRevisionNumber}; published ontology is now v${bundle.revisionNumber}. Use "Exit Sandbox" to rebase onto the latest published revision.`,
        }
      : {
          design: 'Information',
          text: `Restored Local Sandbox for "${bundle.workspace.slug}" from browser IndexedDB.`,
        };
  }

  set({
    quadStore: parsed.store,
    turtleSource: effectiveTurtle,
    prefixes: mergedPrefixes,
    headerComments: parsed.headerComments,
    layoutMap,
    rev: get().rev + 1,
    lastOrigin: existingSandbox ? 'sandbox' : 'load',
    parseError: parsed.parseError,
    diagnostics,
    mode,
    activeLensKey,
    selectedIri: null,
    layoutAlgorithm: normalizeLayoutAlgorithm(activeDiagram?.layoutAlgorithm),
    expandedIris: Array.isArray(existingSandbox?.expandedIris)
      ? existingSandbox.expandedIris.filter((iri) =>
          projections.classes.some((c) => c.iri === iri)
        )
      : [],
    layoutDirty: false,
    isSavingLayout: false,
    focusIriRequest: null,
    ...projections,
    activeSlug: bundle.workspace.slug,
    workspace: bundle.workspace,
    revisionNumber: bundle.revisionNumber,
    lastCommitMessage: bundle.commitMessage || '',
    diagrams,
    tableMappings: bundle.tableMappings || [],
    isDirty: Boolean(existingSandbox),
    isLoading: false,
    loadError: null,
    sandboxUpdatedAt: existingSandbox?.updatedAt ?? null,
    notice,
  });
}

function persistSandboxIfNeeded(state: OntologyStoreState) {
  if (state.mode !== 'sandbox') return;
  const now = new Date().toISOString();
  void saveSandboxRecord({
    slug: state.activeSlug,
    turtleSource: state.turtleSource,
    prefixes: state.prefixes,
    activeLensKey: state.activeLensKey,
    layoutMap: state.layoutMap,
    expandedIris: state.expandedIris,
    baseRevisionNumber: state.revisionNumber,
    updatedAt: now,
  });
}

export const useOntologyStore = create<OntologyStoreState>((set, get) => ({
  ...createInitialState(),

  bootstrap: async (initialSlug?: string) => {
    const token = ++activeLoadToken;
    set({ isLoading: true, loadError: null });
    try {
      const [session, workspaces] = await Promise.all([
        fetchOntologySession(),
        fetchOntologyWorkspaces(),
      ]);
      if (token !== activeLoadToken) return;
      const slug =
        (initialSlug && workspaces.some((w) => w.slug === initialSlug) && initialSlug) ||
        workspaces.find((w) => w.slug === 'core')?.slug ||
        workspaces[0]?.slug ||
        'core';
      set({ session, workspaces });
      const bundle = await fetchOntologyBundle(slug);
      if (token !== activeLoadToken) return;
      await hydrateFromBundle(bundle, session, token, set, get);
    } catch (err) {
      if (token !== activeLoadToken) return;
      const message = err instanceof Error ? err.message : String(err);
      set({ isLoading: false, loadError: message });
    }
  },

  selectWorkspace: async (slug: string) => {
    const cleanSlug = slug.trim().toLowerCase();
    if (!cleanSlug) return;
    const token = ++activeLoadToken;
    set({ isLoading: true, loadError: null });
    try {
      const bundle = await fetchOntologyBundle(cleanSlug);
      if (token !== activeLoadToken) return;
      await hydrateFromBundle(bundle, get().session, token, set, get);
    } catch (err) {
      if (token !== activeLoadToken) return;
      const message = err instanceof Error ? err.message : String(err);
      set({ isLoading: false, loadError: message });
    }
  },

  selectLens: (lensKey: string) => {
    const state = get();
    const diagram = resolveActiveDiagram(state.diagrams, lensKey);
    const savedPositions = parseDiagramPositions(diagram);
    const hasSavedPositions = Object.keys(savedPositions).length > 0;

    // Prefer the target lens's own saved positionsJson; only retain pinned
    // coordinates from the previous lens for IRIs not positioned in this lens.
    const nextLayout: Record<string, LayoutEntry> = hasSavedPositions
      ? { ...savedPositions }
      : { ...state.layoutMap };
    if (hasSavedPositions) {
      for (const [iri, entry] of Object.entries(state.layoutMap)) {
        if (entry?.pinned && !(iri in savedPositions)) {
          nextLayout[iri] = { ...entry };
        }
      }
    }

    set({
      activeLensKey: lensKey,
      layoutMap: nextLayout,
      layoutAlgorithm: diagram
        ? normalizeLayoutAlgorithm(diagram.layoutAlgorithm)
        : state.layoutAlgorithm,
      expandedIris: [],
      layoutDirty: false,
    });
    persistSandboxIfNeeded(get());
  },

  setSelectedIri: (iri) =>
    set((state) => ({
      selectedIri: iri,
      inspectorOpen: iri ? true : state.inspectorOpen,
    })),

  setInspectorOpen: (open) => set({ inspectorOpen: open }),

  toggleInspector: () => set((state) => ({ inspectorOpen: !state.inspectorOpen })),

  setLayoutAlgorithm: (algorithm) => set({ layoutAlgorithm: algorithm }),

  applyCodeEdit: (nextTurtle, externalValidation, expectedRev) => {
    const state = get();
    if (state.mode === 'public' || state.isSaving) return;
    // Drop stale debounced edits if a workspace swap, import, or UI mutation
    // already advanced the monotonic clock.
    if (expectedRev !== undefined && expectedRev !== state.rev) return;
    if (nextTurtle === state.turtleSource && !externalValidation) return;

    const defaultNs = state.workspace?.defaultNamespace || NS.KG;
    const parsed = parseTurtleToModel(nextTurtle);

    // Spec §7.2 invariant: on syntax error, surface diagnostics/parseError while
    // keeping the last valid `quadStore`, derived projections, and `layoutMap` frozen.
    if (parsed.parseError) {
      const diagnostics =
        externalValidation?.diagnostics ||
        validateOntology({ turtleSource: nextTurtle, defaultNamespace: defaultNs });
      set({
        turtleSource: nextTurtle,
        parseError: parsed.parseError,
        diagnostics,
        rev: state.rev + 1,
        lastOrigin: 'code',
        isDirty: true,
      });
      persistSandboxIfNeeded(get());
      return;
    }

    const nextPrefixes =
      Object.keys(parsed.prefixes).length > 0 ? { ...parsed.prefixes } : { ...state.prefixes };
    const diagnostics =
      externalValidation?.diagnostics ||
      validateOntology({
        store: parsed.store,
        prefixes: nextPrefixes,
        turtleSource: nextTurtle,
        defaultNamespace: defaultNs,
      });
    const projections = projectModel(parsed.store, nextPrefixes, defaultNs);

    // Coordinate stability (#3473 §7.2): preserve ALL existing layoutMap entries verbatim,
    // prune deleted/renamed class IRIs, and place ONLY newly added classes near neighbors.
    const prevClassIris = new Set(state.classes.map((c) => c.iri));
    const newlyCreatedIris = projections.classes
      .map((c) => c.iri)
      .filter((iri) => !prevClassIris.has(iri));
    const pruned = pruneLayoutAndExpanded(
      state.layoutMap,
      state.expandedIris,
      projections.classes
    );
    const { layoutMap: nextLayoutMap } = placeNewClassesNearNeighbors(
      pruned.layoutMap,
      projections.classes,
      projections.objectProperties
    );

    const activeDiagram = resolveActiveDiagram(state.diagrams, state.activeLensKey);
    const currentVisible = computeVisibleClassIris(
      projections.classes,
      activeDiagram,
      pruned.expandedIris
    );
    const nextExpanded = [...pruned.expandedIris];
    for (const iri of newlyCreatedIris) {
      if (!currentVisible.has(iri) && !nextExpanded.includes(iri)) {
        nextExpanded.push(iri);
      }
    }

    set({
      quadStore: parsed.store,
      turtleSource: nextTurtle,
      prefixes: nextPrefixes,
      headerComments: parsed.headerComments,
      layoutMap: nextLayoutMap,
      expandedIris: nextExpanded,
      parseError: null,
      diagnostics,
      rev: state.rev + 1,
      lastOrigin: 'code',
      isDirty: true,
      ...projections,
    });
    persistSandboxIfNeeded(get());
  },

  applyCommand: (command) => {
    const state = get();
    if (state.mode === 'public' || state.isSaving) return false;
    if (state.parseError) {
      set({
        notice: {
          design: 'Negative',
          text: `Fix the Turtle syntax error on line ${state.parseError.line} before applying visual edits.`,
        },
      });
      return false;
    }
    const defaultNs = state.workspace?.defaultNamespace || NS.KG;
    const prevClassIris = new Set(state.classes.map((c) => c.iri));
    const clonedStore = new Store(state.quadStore.getQuads(null, null, null, null));
    try {
      applySemanticCommand(clonedStore, state.prefixes, command);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({
        notice: {
          design: 'Negative',
          text: `Semantic edit failed: ${msg}`,
        },
      });
      return false;
    }
    const nextTurtle = serializeTurtle(clonedStore, {
      prefixes: state.prefixes,
      headerComments: state.headerComments,
    });
    const diagnostics = validateOntology({
      store: clonedStore,
      prefixes: state.prefixes,
      turtleSource: nextTurtle,
      defaultNamespace: defaultNs,
    });
    const projections = projectModel(clonedStore, state.prefixes, defaultNs);

    const newlyCreatedIris = projections.classes
      .map((c) => c.iri)
      .filter((iri) => !prevClassIris.has(iri));
    const pruned = pruneLayoutAndExpanded(
      state.layoutMap,
      state.expandedIris,
      projections.classes
    );
    const { layoutMap: nextLayoutMap } = placeNewClassesNearNeighbors(
      pruned.layoutMap,
      projections.classes,
      projections.objectProperties
    );

    const activeDiagram = resolveActiveDiagram(state.diagrams, state.activeLensKey);
    const currentVisible = computeVisibleClassIris(
      projections.classes,
      activeDiagram,
      pruned.expandedIris
    );
    const nextExpanded = [...pruned.expandedIris];
    for (const iri of newlyCreatedIris) {
      if (!currentVisible.has(iri) && !nextExpanded.includes(iri)) {
        nextExpanded.push(iri);
      }
    }

    const nextSelectedIri =
      state.selectedIri &&
      (projections.classes.some((c) => c.iri === state.selectedIri) ||
        projections.objectProperties.some((p) => p.iri === state.selectedIri))
        ? state.selectedIri
        : null;

    set({
      quadStore: clonedStore,
      turtleSource: nextTurtle,
      layoutMap: nextLayoutMap,
      expandedIris: nextExpanded,
      selectedIri: nextSelectedIri,
      parseError: null,
      diagnostics,
      rev: state.rev + 1,
      lastOrigin: 'ui',
      isDirty: true,
      ...projections,
    });
    persistSandboxIfNeeded(get());
    return true;
  },

  updatePrefixes: (nextPrefixes) => {
    const state = get();
    const safePrefixes = validatePrefixesMap(nextPrefixes);
    const defaultNs = state.workspace?.defaultNamespace || NS.KG;
    const nextMode: OntologyStudioMode = state.mode === 'public' ? 'sandbox' : state.mode;
    const now = nextMode === 'sandbox' ? new Date().toISOString() : state.sandboxUpdatedAt;

    // If the buffer currently has a syntax error (e.g. RDF_UNDECLARED_PREFIX),
    // rewrite ONLY the @prefix header lines in-place so the user's in-progress
    // Turtle body is preserved and re-parsed with the new prefix declarations.
    if (state.parseError) {
      const rewrittenTurtle = rewriteTurtlePrefixHeader(state.turtleSource, safePrefixes);
      const reparsed = parseTurtleToModel(rewrittenTurtle);
      if (reparsed.parseError) {
        const diagnostics = validateOntology({
          turtleSource: rewrittenTurtle,
          defaultNamespace: defaultNs,
        });
        set({
          prefixes: safePrefixes,
          turtleSource: rewrittenTurtle,
          parseError: reparsed.parseError,
          diagnostics,
          mode: nextMode,
          sandboxUpdatedAt: now,
          rev: state.rev + 1,
          lastOrigin: 'ui',
          isDirty: true,
          notice: {
            design: 'Critical',
            text: `Updated @prefix declarations, but a syntax error remains on line ${reparsed.parseError.line}.`,
          },
        });
        persistSandboxIfNeeded(get());
        return;
      }

      const diagnostics = validateOntology({
        store: reparsed.store,
        prefixes: safePrefixes,
        turtleSource: rewrittenTurtle,
        defaultNamespace: defaultNs,
      });
      const projections = projectModel(reparsed.store, safePrefixes, defaultNs);
      set({
        quadStore: reparsed.store,
        prefixes: safePrefixes,
        headerComments: reparsed.headerComments,
        turtleSource: rewrittenTurtle,
        parseError: null,
        diagnostics,
        mode: nextMode,
        sandboxUpdatedAt: now,
        rev: state.rev + 1,
        lastOrigin: 'ui',
        isDirty: true,
        notice: {
          design: 'Positive',
          text: `Updated ${Object.keys(safePrefixes).length} prefixes and resolved Turtle parse error.`,
        },
        ...projections,
      });
      persistSandboxIfNeeded(get());
      return;
    }

    const nextTurtle = serializeTurtle(state.quadStore, {
      prefixes: safePrefixes,
      headerComments: state.headerComments,
    });
    const diagnostics = validateOntology({
      store: state.quadStore,
      prefixes: safePrefixes,
      turtleSource: nextTurtle,
      defaultNamespace: defaultNs,
    });
    const projections = projectModel(state.quadStore, safePrefixes, defaultNs);

    set({
      prefixes: safePrefixes,
      turtleSource: nextTurtle,
      parseError: null,
      diagnostics,
      mode: nextMode,
      sandboxUpdatedAt: now,
      rev: state.rev + 1,
      lastOrigin: 'ui',
      isDirty: true,
      notice:
        state.mode === 'public'
          ? {
              design: 'Information',
              text: 'Forked to Local Sandbox (IndexedDB) to apply prefix changes.',
            }
          : {
              design: 'Positive',
              text: `Updated ${Object.keys(safePrefixes).length} namespace prefixes.`,
            },
      ...projections,
    });
    persistSandboxIfNeeded(get());
  },

  updateLayoutEntry: (iri, entry) => {
    const state = get();
    set({
      layoutMap: {
        ...state.layoutMap,
        [iri]: entry,
      },
      layoutDirty: state.mode === 'public' ? false : true,
    });
    persistSandboxIfNeeded(get());
  },

  batchUpdateLayout: (updates, opts) => {
    const state = get();
    const nextLayout: Record<string, LayoutEntry> = { ...state.layoutMap };
    for (const [iri, entry] of Object.entries(updates)) {
      nextLayout[iri] = {
        ...state.layoutMap[iri],
        ...entry,
      };
    }
    const nextDirty =
      state.mode === 'public'
        ? false
        : opts?.markDirty === false
          ? state.layoutDirty
          : true;
    set({
      layoutMap: nextLayout,
      layoutDirty: nextDirty,
    });
    persistSandboxIfNeeded(get());
  },

  toggleNodePin: (iri, fallbackPos) => {
    const state = get();
    const existing = state.layoutMap[iri];
    const coords = hasFiniteCoordinates(existing)
      ? { x: existing.x, y: existing.y }
      : fallbackPos && Number.isFinite(fallbackPos.x) && Number.isFinite(fallbackPos.y)
        ? { x: Math.round(fallbackPos.x), y: Math.round(fallbackPos.y) }
        : {};
    set({
      layoutMap: {
        ...state.layoutMap,
        [iri]: { ...existing, ...coords, pinned: !existing?.pinned },
      },
      layoutDirty: state.mode === 'public' ? false : true,
    });
    persistSandboxIfNeeded(get());
  },

  toggleNodeCollapsed: (iri, fallbackPos) => {
    const state = get();
    const existing = state.layoutMap[iri];
    const coords = hasFiniteCoordinates(existing)
      ? { x: existing.x, y: existing.y }
      : fallbackPos && Number.isFinite(fallbackPos.x) && Number.isFinite(fallbackPos.y)
        ? { x: Math.round(fallbackPos.x), y: Math.round(fallbackPos.y) }
        : {};
    set({
      layoutMap: {
        ...state.layoutMap,
        [iri]: { ...existing, ...coords, collapsed: !existing?.collapsed },
      },
      layoutDirty: state.mode === 'public' ? false : true,
    });
    persistSandboxIfNeeded(get());
  },

  toggleNodeShowInherited: (iri, fallbackPos) => {
    const state = get();
    const existing = state.layoutMap[iri];
    const coords = hasFiniteCoordinates(existing)
      ? { x: existing.x, y: existing.y }
      : fallbackPos && Number.isFinite(fallbackPos.x) && Number.isFinite(fallbackPos.y)
        ? { x: Math.round(fallbackPos.x), y: Math.round(fallbackPos.y) }
        : {};
    set({
      layoutMap: {
        ...state.layoutMap,
        [iri]: { ...existing, ...coords, showInherited: !existing?.showInherited },
      },
      layoutDirty: state.mode === 'public' ? false : true,
    });
    persistSandboxIfNeeded(get());
  },

  expandNeighbors: (classIri) => {
    const state = get();
    const activeDiagram = resolveActiveDiagram(state.diagrams, state.activeLensKey);
    const currentVisible = computeVisibleClassIris(
      state.classes,
      activeDiagram,
      state.expandedIris
    );
    const neighbors = computeOneHopNeighbors(classIri, state.classes, state.objectProperties);
    const toAdd = neighbors.filter((iri) => !currentVisible.has(iri));
    if (toAdd.length === 0) return 0;

    const nextExpanded = [...new Set([...state.expandedIris, ...toAdd])];
    const { layoutMap: nextLayoutMap } = placeNewClassesNearNeighbors(
      state.layoutMap,
      state.classes.filter((c) => currentVisible.has(c.iri) || toAdd.includes(c.iri)),
      state.objectProperties
    );
    set({
      expandedIris: nextExpanded,
      layoutMap: nextLayoutMap,
      notice: {
        design: 'Information',
        text: `Expanded ${toAdd.length} connected neighbor ${toAdd.length === 1 ? 'class' : 'classes'} into view.`,
      },
    });
    persistSandboxIfNeeded(get());
    return toAdd.length;
  },

  expandSubclasses: (classIri) => {
    const state = get();
    const activeDiagram = resolveActiveDiagram(state.diagrams, state.activeLensKey);
    const currentVisible = computeVisibleClassIris(
      state.classes,
      activeDiagram,
      state.expandedIris
    );
    const subclasses = computeTransitiveSubclasses(classIri, state.classes);
    const toAdd = subclasses.filter((iri) => !currentVisible.has(iri));
    if (toAdd.length === 0) return 0;

    const nextExpanded = [...new Set([...state.expandedIris, ...toAdd])];
    const { layoutMap: nextLayoutMap } = placeNewClassesNearNeighbors(
      state.layoutMap,
      state.classes.filter((c) => currentVisible.has(c.iri) || toAdd.includes(c.iri)),
      state.objectProperties
    );
    set({
      expandedIris: nextExpanded,
      layoutMap: nextLayoutMap,
      notice: {
        design: 'Information',
        text: `Expanded ${toAdd.length} subclass${toAdd.length === 1 ? '' : 'es'} into view.`,
      },
    });
    persistSandboxIfNeeded(get());
    return toAdd.length;
  },

  revealIrisInView: (iris) => {
    const state = get();
    const activeDiagram = resolveActiveDiagram(state.diagrams, state.activeLensKey);
    const currentVisible = computeVisibleClassIris(
      state.classes,
      activeDiagram,
      state.expandedIris
    );
    const toAdd = iris.filter((iri) => !currentVisible.has(iri));
    if (toAdd.length === 0) return;

    const nextExpanded = [...new Set([...state.expandedIris, ...toAdd])];
    const { layoutMap: nextLayoutMap } = placeNewClassesNearNeighbors(
      state.layoutMap,
      state.classes.filter((c) => currentVisible.has(c.iri) || toAdd.includes(c.iri)),
      state.objectProperties
    );
    set({ expandedIris: nextExpanded, layoutMap: nextLayoutMap });
    persistSandboxIfNeeded(get());
  },

  resetLensFilter: () => {
    set({
      expandedIris: [],
      notice: {
        design: 'Information',
        text: 'Restored default lens class filter.',
      },
    });
    persistSandboxIfNeeded(get());
  },

  requestFocusIri: (iri) => {
    const state = get();
    // Auto-reveal class (or domain/range of object property) if hidden by active lens
    const isClass = state.classes.some((c) => c.iri === iri);
    if (isClass) {
      state.revealIrisInView([iri]);
    } else {
      const prop = state.objectProperties.find((p) => p.iri === iri);
      if (prop) {
        state.revealIrisInView([...prop.domains, ...prop.ranges]);
      }
    }
    set({
      selectedIri: iri,
      inspectorOpen: true,
      focusIriRequest: {
        iri,
        nonce: Date.now() + Math.random(),
      },
    });
  },

  saveDiagramLayout: async (viewport) => {
    const state = get();
    if (state.mode === 'public') {
      set({
        notice: {
          design: 'Information',
          text: 'Fork to Local Sandbox (or sign in as Admin) to persist diagram layouts.',
        },
      });
      return false;
    }

    const pruned = pruneLayoutAndExpanded(state.layoutMap, state.expandedIris, state.classes);

    if (state.mode === 'sandbox') {
      const now = new Date().toISOString();
      await saveSandboxRecord({
        slug: state.activeSlug,
        turtleSource: state.turtleSource,
        prefixes: state.prefixes,
        activeLensKey: state.activeLensKey,
        layoutMap: pruned.layoutMap,
        expandedIris: pruned.expandedIris,
        baseRevisionNumber: state.revisionNumber,
        updatedAt: now,
      });
      set({
        layoutMap: pruned.layoutMap,
        expandedIris: pruned.expandedIris,
        layoutDirty: false,
        sandboxUpdatedAt: now,
        notice: {
          design: 'Positive',
          text: `Saved "${state.activeLensKey}" diagram layout to Local Sandbox (IndexedDB).`,
        },
      });
      return true;
    }

    // Admin mode: persist to CAP OntologyDiagrams via POST /graph/saveOntologyDiagram
    const activeDiagram = resolveActiveDiagram(state.diagrams, state.activeLensKey);
    const existingVp = parseLensViewport(activeDiagram);
    const mergedViewport: LensViewport = {
      ...existingVp,
      ...(viewport
        ? {
            x: Math.round(viewport.x),
            y: Math.round(viewport.y),
            zoom: Number(viewport.zoom.toFixed(3)),
          }
        : {}),
    };

    // Preserve newly revealed/created IRIs on non-'full' lenses within CAP's 2000-char cap
    if (state.activeLensKey !== 'full' && pruned.expandedIris.length > 0) {
      const baseVisible = Array.isArray(existingVp.visibleIris) ? existingVp.visibleIris : [];
      mergedViewport.visibleIris = [...new Set([...baseVisible, ...pruned.expandedIris])];
    }

    set({ isSavingLayout: true, layoutMap: pruned.layoutMap, expandedIris: pruned.expandedIris });
    try {
      const saved = await saveOntologyDiagramApi({
        slug: state.activeSlug,
        diagramId: activeDiagram?.ID,
        lensKey: state.activeLensKey,
        name: activeDiagram?.name || state.activeLensKey,
        description: activeDiagram?.description || '',
        sortOrder: activeDiagram?.sortOrder ?? 50,
        isDefault: Boolean(activeDiagram?.isDefault),
        layoutAlgorithm: state.layoutAlgorithm,
        positionsJson: JSON.stringify(pruned.layoutMap),
        viewportJson: serializeSafeViewportJson(mergedViewport),
      });

      const latest = get();
      const nextDiagrams = latest.diagrams.some((d) => d.lensKey === saved.lensKey)
        ? latest.diagrams.map((d) => (d.lensKey === saved.lensKey ? saved : d))
        : [...latest.diagrams, saved];

      set({
        diagrams: nextDiagrams,
        layoutDirty: false,
        isSavingLayout: false,
        notice: {
          design: 'Positive',
          text: `Saved layout for "${saved.name}" (${Object.keys(pruned.layoutMap).length} positioned nodes).`,
        },
      });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({
        isSavingLayout: false,
        notice: {
          design: 'Negative',
          text: `Failed to save diagram layout: ${message}`,
        },
      });
      return false;
    }
  },

  forkToSandbox: async () => {
    const state = get();
    const now = new Date().toISOString();
    await saveSandboxRecord({
      slug: state.activeSlug,
      turtleSource: state.turtleSource,
      prefixes: state.prefixes,
      activeLensKey: state.activeLensKey,
      layoutMap: state.layoutMap,
      expandedIris: state.expandedIris,
      baseRevisionNumber: state.revisionNumber,
      updatedAt: now,
    });
    set({
      mode: 'sandbox',
      sandboxUpdatedAt: now,
      notice: {
        design: 'Information',
        text: 'Forked to Local Sandbox. Edits are saved locally in IndexedDB with zero server writes.',
      },
    });
  },

  exitSandbox: async () => {
    const state = get();
    const token = ++activeLoadToken;
    await deleteSandboxRecord(state.activeSlug);
    set({ isLoading: true, sandboxUpdatedAt: null });
    try {
      const bundle = await fetchOntologyBundle(state.activeSlug);
      if (token !== activeLoadToken) return;
      await hydrateFromBundle(bundle, state.session, token, set, get);
      if (token !== activeLoadToken) return;
      set({
        notice: {
          design: 'Information',
          text: 'Discarded Local Sandbox and restored published ontology.',
        },
      });
    } catch (err) {
      if (token !== activeLoadToken) return;
      const message = err instanceof Error ? err.message : String(err);
      set({ isLoading: false, loadError: message });
    }
  },

  saveAdminRevision: async (commitMessage: string) => {
    const state = get();
    if (state.mode !== 'admin' || !state.session.canEditOntology) {
      set({
        notice: {
          design: 'Negative',
          text: 'Admin Live Editor role (KnowledgeGraph.Admin) is required to save revisions.',
        },
      });
      return false;
    }
    if (state.parseError) {
      set({
        notice: {
          design: 'Negative',
          text: `Fix Turtle syntax error on line ${state.parseError.line} before saving.`,
        },
      });
      return false;
    }

    const resolvedCommitMessage =
      commitMessage.trim() || `Update ${state.activeSlug} ontology`;
    const savingSlug = state.activeSlug;
    const expectedRevision = state.revisionNumber;

    set({ isSaving: true });
    try {
      const result = await saveOntologyRevisionApi({
        slug: savingSlug,
        turtleSource: state.turtleSource,
        commitMessage: resolvedCommitMessage,
        prefixesJson: JSON.stringify(state.prefixes),
        expectedRevision,
      });

      // Read fresh store state after await so we never regress rev or clobber
      // another workspace if the user navigated away.
      const latest = get();
      if (latest.activeSlug !== savingSlug) {
        set({ isSaving: false });
        return true;
      }

      const defaultNs = latest.workspace?.defaultNamespace || NS.KG;
      const parsed = parseTurtleToModel(result.turtleSource);
      const nextPrefixes =
        Object.keys(parsed.prefixes).length > 0 ? { ...parsed.prefixes } : { ...latest.prefixes };
      const diagnostics = validateOntology({
        store: parsed.store,
        prefixes: nextPrefixes,
        turtleSource: result.turtleSource,
        defaultNamespace: defaultNs,
      });
      const projections = projectModel(parsed.store, nextPrefixes, defaultNs);

      set({
        quadStore: parsed.store,
        turtleSource: result.turtleSource,
        prefixes: nextPrefixes,
        headerComments: parsed.headerComments,
        parseError: null,
        diagnostics,
        revisionNumber: result.revisionNumber,
        lastCommitMessage: resolvedCommitMessage,
        isDirty: false,
        isSaving: false,
        rev: latest.rev + 1,
        lastOrigin: 'ui',
        workspace: latest.workspace
          ? {
              ...latest.workspace,
              currentRevision: result.revisionNumber,
              classCount: result.classCount,
              propertyCount: result.propertyCount,
              tripleCount: result.tripleCount,
              validationErrors: result.validationErrors,
            }
          : null,
        notice: {
          design: 'Positive',
          text: `Saved Revision #${result.revisionNumber} (${result.tripleCount} triples${
            result.syncedToKge ? ', synced to HANA KGE' : ''
          }).`,
        },
        ...projections,
      });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({
        isSaving: false,
        notice: {
          design: 'Negative',
          text: `Failed to save revision: ${message}`,
        },
      });
      return false;
    }
  },

  rollbackToRevision: async (targetRevisionNumber: number) => {
    const state = get();
    if (state.mode !== 'admin' || !state.session.canEditOntology) {
      set({
        notice: {
          design: 'Negative',
          text: 'Admin Live Editor role (KnowledgeGraph.Admin) is required to restore revisions.',
        },
      });
      return false;
    }
    const targetSlug = state.activeSlug;
    set({ isSaving: true });
    try {
      const result = await rollbackOntologyRevisionApi({
        slug: targetSlug,
        revisionNumber: targetRevisionNumber,
      });

      const latest = get();
      if (latest.activeSlug !== targetSlug) {
        set({ isSaving: false });
        return true;
      }

      const defaultNs = latest.workspace?.defaultNamespace || NS.KG;
      const parsed = parseTurtleToModel(result.turtleSource);
      const nextPrefixes =
        Object.keys(parsed.prefixes).length > 0 ? { ...parsed.prefixes } : { ...latest.prefixes };
      const diagnostics = validateOntology({
        store: parsed.store,
        prefixes: nextPrefixes,
        turtleSource: result.turtleSource,
        defaultNamespace: defaultNs,
      });
      const projections = projectModel(parsed.store, nextPrefixes, defaultNs);
      const pruned = pruneLayoutAndExpanded(
        latest.layoutMap,
        latest.expandedIris,
        projections.classes
      );

      set({
        quadStore: parsed.store,
        turtleSource: result.turtleSource,
        prefixes: nextPrefixes,
        headerComments: parsed.headerComments,
        layoutMap: pruned.layoutMap,
        expandedIris: pruned.expandedIris,
        parseError: null,
        diagnostics,
        revisionNumber: result.revisionNumber,
        lastCommitMessage: `Rollback to revision ${targetRevisionNumber}`,
        isDirty: false,
        isSaving: false,
        rev: latest.rev + 1,
        lastOrigin: 'load',
        workspace: latest.workspace
          ? {
              ...latest.workspace,
              currentRevision: result.revisionNumber,
              classCount: result.classCount,
              propertyCount: result.propertyCount,
              tripleCount: result.tripleCount,
              validationErrors: result.validationErrors,
            }
          : null,
        workspaces: latest.workspaces.map((w) =>
          w.slug === targetSlug ? { ...w, currentRevision: result.revisionNumber } : w
        ),
        notice: {
          design: 'Positive',
          text: `Restored Revision #${targetRevisionNumber} as new Revision #${result.revisionNumber} (${result.tripleCount} triples${
            result.syncedToKge ? ', synced to HANA KGE' : ''
          }).`,
        },
        ...projections,
      });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({
        isSaving: false,
        notice: {
          design: 'Negative',
          text: `Failed to rollback revision: ${message}`,
        },
      });
      return false;
    }
  },

  upsertTableMapping: async (params) => {
    const state = get();
    if (state.mode !== 'admin' || !state.session.canEditOntology) {
      set({
        notice: {
          design: 'Negative',
          text: 'Admin Live Editor role (KnowledgeGraph.Admin) is required to edit HANA table mappings.',
        },
      });
      return null;
    }
    const targetSlug = state.activeSlug;
    try {
      const saved = await upsertTableMappingApi({
        slug: targetSlug,
        ...params,
      });
      const latest = get();
      if (latest.activeSlug !== targetSlug) return saved;
      const exists = latest.tableMappings.some((m) => m.ID === saved.ID);
      const nextMappings = exists
        ? latest.tableMappings.map((m) => (m.ID === saved.ID ? saved : m))
        : [...latest.tableMappings, saved];
      nextMappings.sort((a, b) => {
        const cmp = a.subjectClassIri.localeCompare(b.subjectClassIri);
        return cmp !== 0 ? cmp : a.mappingKind.localeCompare(b.mappingKind);
      });
      set({
        tableMappings: nextMappings,
        notice: {
          design: 'Positive',
          text: `${exists ? 'Updated' : 'Created'} HANA mapping for ${saved.cdsEntityName} (${saved.mappingKind}).`,
        },
      });
      return saved;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({
        notice: {
          design: 'Negative',
          text: `Failed to save HANA mapping: ${message}`,
        },
      });
      return null;
    }
  },

  deleteTableMapping: async (mappingId: string) => {
    const state = get();
    if (state.mode !== 'admin' || !state.session.canEditOntology) {
      set({
        notice: {
          design: 'Negative',
          text: 'Admin Live Editor role (KnowledgeGraph.Admin) is required to delete HANA table mappings.',
        },
      });
      return false;
    }
    const targetSlug = state.activeSlug;
    try {
      await deleteTableMappingApi(mappingId);
      const latest = get();
      if (latest.activeSlug !== targetSlug) return true;
      set({
        tableMappings: latest.tableMappings.filter((m) => m.ID !== mappingId),
        notice: {
          design: 'Positive',
          text: 'Deleted HANA table mapping.',
        },
      });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({
        notice: {
          design: 'Negative',
          text: `Failed to delete HANA mapping: ${message}`,
        },
      });
      return false;
    }
  },

  importRdf: async (rawContent: string, fromFormat: RdfFormat) => {
    const state = get();
    const defaultNs = state.workspace?.defaultNamespace || NS.KG;
    const importedTurtle = convertRdfFormat(rawContent, fromFormat, 'ttl');
    const parsed = parseTurtleToModel(importedTurtle);
    if (parsed.parseError) {
      throw new Error(parsed.parseError.message);
    }

    const nextPrefixes =
      Object.keys(parsed.prefixes).length > 0 ? { ...parsed.prefixes } : { ...state.prefixes };
    const diagnostics = validateOntology({
      store: parsed.store,
      prefixes: nextPrefixes,
      turtleSource: importedTurtle,
      defaultNamespace: defaultNs,
    });
    const projections = projectModel(parsed.store, nextPrefixes, defaultNs);

    const nextMode: OntologyStudioMode = state.mode === 'public' ? 'sandbox' : state.mode;
    const now = nextMode === 'sandbox' ? new Date().toISOString() : state.sandboxUpdatedAt;

    set({
      quadStore: parsed.store,
      turtleSource: importedTurtle,
      prefixes: nextPrefixes,
      headerComments: parsed.headerComments,
      parseError: null,
      diagnostics,
      mode: nextMode,
      sandboxUpdatedAt: now,
      rev: state.rev + 1,
      lastOrigin: 'import',
      isDirty: true,
      notice: {
        design: 'Positive',
        text: `Imported ${fromFormat.toUpperCase()} ontology (${projections.stats.tripleCount} triples)${
          state.mode === 'public' ? ' into Local Sandbox' : ''
        }.`,
      },
      ...projections,
    });
    persistSandboxIfNeeded(get());
  },

  exportRdf: (toFormat: RdfFormat) => {
    const state = get();
    if (toFormat === 'ttl' && state.parseError) {
      return state.turtleSource;
    }
    return serializeRdfFormat(state.quadStore, toFormat, {
      prefixes: state.prefixes,
      headerComments: state.headerComments,
    });
  },

  requestRevealLine: (line: number, column = 1) => {
    set({
      revealLineRequest: {
        line: Math.max(1, line),
        column: Math.max(1, column),
        nonce: Date.now() + Math.random(),
      },
    });
  },

  requestSparqlQuery: (query: string, label?: string) => {
    set({
      sparqlQueryRequest: {
        query,
        label,
        nonce: Date.now() + Math.random(),
      },
    });
  },

  clearSparqlQueryRequest: () => set({ sparqlQueryRequest: null }),

  clearNotice: () => set({ notice: null }),

  resetForTests: () => {
    activeLoadToken = 0;
    set(createInitialState());
  },
}));
