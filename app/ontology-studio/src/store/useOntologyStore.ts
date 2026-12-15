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
  type OntologySessionInfo,
  type OntologyWorkspaceSummary,
  type OntologyDiagramDto,
  type OntologyTableMappingDto,
  type OntologyBundle,
} from '../api/ontology-api';
import {
  loadSandboxRecord,
  saveSandboxRecord,
  deleteSandboxRecord,
  type LayoutEntry,
} from '../lib/sandbox-db';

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

  // Actions
  bootstrap: (initialSlug?: string) => Promise<void>;
  selectWorkspace: (slug: string) => Promise<void>;
  selectLens: (lensKey: string) => void;
  applyCodeEdit: (
    nextTurtle: string,
    externalValidation?: { parseError: ParseError | null; diagnostics: ValidationResult }
  ) => void;
  applyCommand: (command: Record<string, unknown>) => void;
  updatePrefixes: (nextPrefixes: Record<string, string>) => void;
  updateLayoutEntry: (iri: string, entry: LayoutEntry) => void;
  forkToSandbox: () => Promise<void>;
  exitSandbox: () => Promise<void>;
  saveAdminRevision: (commitMessage: string) => Promise<boolean>;
  importRdf: (rawContent: string, fromFormat: RdfFormat) => Promise<void>;
  exportRdf: (toFormat: RdfFormat) => string;
  requestRevealLine: (line: number, column?: number) => void;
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
  };
}

async function hydrateFromBundle(
  bundle: OntologyBundle,
  session: OntologySessionInfo,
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

  const effectiveTurtle = existingSandbox ? existingSandbox.turtleSource : bundle.turtleSource;
  const parsed = parseTurtleToModel(effectiveTurtle);
  const bundlePrefixes = safeJsonParse<Record<string, string>>(bundle.workspace.prefixesJson, {});
  const mergedPrefixes = existingSandbox?.prefixes && Object.keys(existingSandbox.prefixes).length > 0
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
    notice: existingSandbox
      ? {
          design: 'Information',
          text: `Restored Local Sandbox for "${bundle.workspace.slug}" from browser IndexedDB.`,
        }
      : null,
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
    baseRevisionNumber: state.revisionNumber,
    updatedAt: now,
  });
}

export const useOntologyStore = create<OntologyStoreState>((set, get) => ({
  ...createInitialState(),

  bootstrap: async (initialSlug?: string) => {
    set({ isLoading: true, loadError: null });
    try {
      const [session, workspaces] = await Promise.all([
        fetchOntologySession(),
        fetchOntologyWorkspaces(),
      ]);
      const slug =
        (initialSlug && workspaces.some((w) => w.slug === initialSlug) && initialSlug) ||
        workspaces.find((w) => w.slug === 'core')?.slug ||
        workspaces[0]?.slug ||
        'core';
      set({ session, workspaces });
      const bundle = await fetchOntologyBundle(slug);
      await hydrateFromBundle(bundle, session, set, get);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({ isLoading: false, loadError: message });
    }
  },

  selectWorkspace: async (slug: string) => {
    const cleanSlug = slug.trim().toLowerCase();
    if (!cleanSlug) return;
    set({ isLoading: true, loadError: null });
    try {
      const bundle = await fetchOntologyBundle(cleanSlug);
      await hydrateFromBundle(bundle, get().session, set, get);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({ isLoading: false, loadError: message });
    }
  },

  selectLens: (lensKey: string) => {
    const state = get();
    const diagram = state.diagrams.find((d) => d.lensKey === lensKey);
    const nextLayout =
      Object.keys(parseDiagramPositions(diagram)).length > 0
        ? parseDiagramPositions(diagram)
        : state.layoutMap;
    set({ activeLensKey: lensKey, layoutMap: nextLayout });
    persistSandboxIfNeeded(get());
  },

  applyCodeEdit: (nextTurtle, externalValidation) => {
    const state = get();
    if (state.mode === 'public') return;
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

    // Preserve every existing { x, y, pinned } coordinate in layoutMap!
    set({
      quadStore: parsed.store,
      turtleSource: nextTurtle,
      prefixes: nextPrefixes,
      headerComments: parsed.headerComments,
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
    if (state.mode === 'public') return;
    const defaultNs = state.workspace?.defaultNamespace || NS.KG;
    const clonedStore = new Store(state.quadStore.getQuads(null, null, null, null));
    applySemanticCommand(clonedStore, state.prefixes, command);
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

    set({
      quadStore: clonedStore,
      turtleSource: nextTurtle,
      parseError: null,
      diagnostics,
      rev: state.rev + 1,
      lastOrigin: 'ui',
      isDirty: true,
      ...projections,
    });
    persistSandboxIfNeeded(get());
  },

  updatePrefixes: (nextPrefixes) => {
    const state = get();
    const safePrefixes = validatePrefixesMap(nextPrefixes);
    const defaultNs = state.workspace?.defaultNamespace || NS.KG;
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

    // If user is in Public Viewer and edits prefixes, auto-fork to Local Sandbox
    const nextMode: OntologyStudioMode = state.mode === 'public' ? 'sandbox' : state.mode;
    const now = nextMode === 'sandbox' ? new Date().toISOString() : state.sandboxUpdatedAt;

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
    });
    persistSandboxIfNeeded(get());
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
    await deleteSandboxRecord(state.activeSlug);
    set({ isLoading: true, sandboxUpdatedAt: null });
    try {
      const bundle = await fetchOntologyBundle(state.activeSlug);
      await hydrateFromBundle(bundle, state.session, set, get);
      set({
        notice: {
          design: 'Information',
          text: 'Discarded Local Sandbox and restored published ontology.',
        },
      });
    } catch (err) {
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

    set({ isSaving: true });
    try {
      const result = await saveOntologyRevisionApi({
        slug: state.activeSlug,
        turtleSource: state.turtleSource,
        commitMessage: commitMessage.trim() || `Update ${state.activeSlug} ontology`,
        prefixesJson: JSON.stringify(state.prefixes),
      });

      const defaultNs = state.workspace?.defaultNamespace || NS.KG;
      const parsed = parseTurtleToModel(result.turtleSource);
      const nextPrefixes =
        Object.keys(parsed.prefixes).length > 0 ? { ...parsed.prefixes } : { ...state.prefixes };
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
        lastCommitMessage: commitMessage.trim(),
        isDirty: false,
        isSaving: false,
        rev: state.rev + 1,
        lastOrigin: 'ui',
        workspace: state.workspace
          ? {
              ...state.workspace,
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

  clearNotice: () => set({ notice: null }),

  resetForTests: () => set(createInitialState()),
}));
