import { create } from 'zustand';
import {
  BLOCK_REGISTRY,
  createAllDefaultWorkspaceDocuments,
  createDefaultSection,
  createDefaultWorkspaceDocument,
  generateUuid,
  PAGE_SLUGS,
  validateHomepageLayoutDocument,
  type CanonicalShelfSlot,
  type CardOverride,
  type HomepageLayoutDocument,
  type LayoutSection,
  type PageSlug,
  type PinnedCardSlot,
  type ResolvedCardData,
  type SeoMeta,
  type ValidationResult,
} from '@tutorials/homepage-layout';
import {
  cancelHomepageSchedule,
  ConflictError,
  createCapCurationAdapter,
  getHomepageEditorBundle,
  listHomepageWorkspaces,
  publishHomepageLayout,
  rollbackHomepageLayout,
  saveHomepageDraft,
  scheduleHomepageLayout,
  setEditorPublishPolicy,
  validateHomepageLayout,
} from '../api/editorApi';
import { setCurationClientAdapter } from '../lib/curation-client';

export type ViewportPreset = 'desktop' | 'tablet' | 'mobile';
export type CanvasTheme = 'light' | 'dark';
export type CanvasMode = 'wysiwyg' | 'ssr-preview';
export type WorkspaceStatus = 'DRAFT_ONLY' | 'PUBLISHED' | 'SCHEDULED';
export type PinnedSlotTarget = 'manual' | 'fallback';

export const MAX_MANUAL_SLOTS = 24;
export const MAX_FALLBACK_SLOTS = 6;
export const MAX_CANONICAL_SLOTS = 50;

export const VIEWPORT_WIDTHS: Readonly<Record<ViewportPreset, number>> = Object.freeze({
  desktop: 1440,
  tablet: 768,
  mobile: 375,
});

export const MAX_UNDO_HISTORY = 100;
export const COALESCE_WINDOW_MS = 500;

export interface EditorCapabilities {
  isSuperAdmin: boolean;
  editorAllowAdminPublish: boolean;
  canSaveDraft: boolean;
  canSharePreview: boolean;
  canPublish: boolean;
}

export interface WorkspaceMetadata {
  pageSlug: PageSlug;
  status: WorkspaceStatus;
  draftRevision: number;
  publishedRevisionNumber: number | null;
  scheduledPublishAt: string | null;
  isDirty: boolean;
  lastSavedAt: string | null;
}

export interface EditorNotice {
  design: 'Information' | 'Positive' | 'Critical' | 'Negative';
  text: string;
}

export interface CommitOptions {
  /**
   * When consecutive mutations share the same `coalesceKey` within
   * `COALESCE_WINDOW_MS` (500ms), they coalesce into a single undo entry
   * instead of creating one history step per keystroke.
   */
  coalesceKey?: string;
  /** Optional clock override for deterministic unit tests. */
  now?: number;
}

export interface EditorConflictState {
  pageSlug: PageSlug;
  message: string;
}

export interface EditorStoreState {
  activePageSlug: PageSlug;
  documentsBySlug: Record<PageSlug, HomepageLayoutDocument>;
  savedDocumentsBySlug: Record<PageSlug, HomepageLayoutDocument>;
  workspaceMetaBySlug: Record<PageSlug, WorkspaceMetadata>;

  // Live CAP server connection + 409 conflict state
  serverConnected: boolean;
  conflict: EditorConflictState | null;

  // Undo / Redo stacks for the active workspace (max 100 entries)
  past: HomepageLayoutDocument[];
  present: HomepageLayoutDocument;
  future: HomepageLayoutDocument[];
  lastCoalesceKey: string | null;
  lastCoalesceAt: number;

  // Selection
  selectedSectionId: string | null;
  selectedSlotId: string | null;

  // Viewport & Canvas controls
  viewport: ViewportPreset;
  canvasTheme: CanvasTheme;
  canvasMode: CanvasMode;

  // Validation guardrails (live client-side evaluation)
  validation: ValidationResult;

  // Two-tier RBAC capabilities (Admin vs SuperAdmin + promotion toggle)
  capabilities: EditorCapabilities;

  // Optional runtime preview context overrides (resolved cards + live dynamic shelf previews)
  previewContextOverrides: Record<string, unknown> | null;

  // Transient UI state
  isSaving: boolean;
  notice: EditorNotice | null;

  // Actions
  selectWorkspace: (slug: PageSlug) => void;
  commitDocumentChange: (
    updater: (doc: HomepageLayoutDocument) => HomepageLayoutDocument,
    options?: CommitOptions,
  ) => void;
  updateSeoMeta: (patch: Partial<SeoMeta>, options?: CommitOptions) => void;
  updateSection: <T extends LayoutSection>(
    sectionId: string,
    updater: (section: T) => T,
    options?: CommitOptions,
  ) => void;
  toggleSectionVisibility: (sectionId: string) => void;
  moveSection: (sectionId: string, direction: 'up' | 'down') => void;
  reorderSections: (activeId: string, overId: string) => void;
  reorderShelfSlots: (
    sectionId: string,
    activeSlotId: string,
    overSlotId: string,
    target?: PinnedSlotTarget,
  ) => void;
  duplicateSection: (sectionId: string) => void;
  removeSection: (sectionId: string) => void;
  addSection: (type: LayoutSection['type'], insertAfterId?: string | null) => void;

  // Manual & Fallback Pinned Card Slot mutations
  addPinnedSlot: (
    sectionId: string,
    slot: Omit<PinnedCardSlot, 'slotId' | 'requiresLogin' | 'overrides'> & {
      slotId?: string;
      requiresLogin?: boolean;
      overrides?: CardOverride;
    },
    target?: PinnedSlotTarget,
    resolvedCard?: ResolvedCardData,
    options?: { selectAfterAdd?: boolean },
  ) => string | null;
  removePinnedSlot: (sectionId: string, slotId: string, target?: PinnedSlotTarget) => void;
  updatePinnedSlot: (
    sectionId: string,
    slotId: string,
    updater: (slot: PinnedCardSlot) => PinnedCardSlot,
    options?: CommitOptions,
    target?: PinnedSlotTarget,
  ) => void;
  resetPinnedSlotOverride: (
    sectionId: string,
    slotId: string,
    field?: keyof CardOverride | 'all',
    target?: PinnedSlotTarget,
  ) => void;

  // Canonical Verb Shelf Slot mutations (draft-isolated until Publish)
  addCanonicalSlot: (
    sectionId: string,
    slot: Omit<
      CanonicalShelfSlot,
      | 'slotId'
      | 'sortOrder'
      | 'isExternal'
      | 'isActive'
      | 'requiresLogin'
      | 'linkStatus'
      | 'personaTags'
      | 'personaWeight'
      | 'personaHidden'
      | 'overrides'
    > & {
      slotId?: string;
      sortOrder?: number;
      isExternal?: boolean;
      isActive?: boolean;
      requiresLogin?: boolean;
      linkStatus?: CanonicalShelfSlot['linkStatus'];
      personaTags?: string[];
      personaWeight?: number;
      personaHidden?: string[];
      overrides?: CardOverride;
    },
    options?: { selectAfterAdd?: boolean },
  ) => string | null;
  removeCanonicalSlot: (sectionId: string, slotId: string) => void;
  updateCanonicalSlot: (
    sectionId: string,
    slotId: string,
    updater: (slot: CanonicalShelfSlot) => CanonicalShelfSlot,
    options?: CommitOptions,
  ) => void;
  resetCanonicalSlotOverride: (
    sectionId: string,
    slotId: string,
    field?: keyof CardOverride | 'all',
  ) => void;

  // Live Knowledge Graph dynamic shelf preview injection
  setDynamicShelfPreview: (sectionId: string, items: ResolvedCardData[]) => void;
  clearDynamicShelfPreview: (sectionId: string) => void;

  undo: () => void;
  redo: () => void;

  selectSection: (sectionId: string | null) => void;
  selectSlot: (sectionId: string, slotId: string | null) => void;

  setViewport: (viewport: ViewportPreset) => void;
  setCanvasTheme: (theme: CanvasTheme) => void;
  toggleCanvasTheme: () => void;
  setCanvasMode: (mode: CanvasMode) => void;

  setCapabilities: (caps: Partial<EditorCapabilities>) => void;
  setEditorAllowAdminPublish: (allow: boolean) => void;

  // Live CAP backend integration (PR 4)
  bootstrapFromServer: (initialSlug?: PageSlug) => Promise<void>;
  loadWorkspaceFromServer: (slug: PageSlug) => Promise<void>;
  reloadActiveWorkspaceFromServer: () => Promise<void>;
  saveDraft: (options?: { createSnapshot?: boolean; commitMessage?: string }) => Promise<boolean>;
  runServerValidation: () => Promise<void>;
  publishActiveWorkspace: (commitMessage?: string) => Promise<boolean>;
  scheduleActiveWorkspace: (params: {
    publishAt: string;
    unpublishAt?: string | null;
    commitMessage?: string;
  }) => Promise<boolean>;
  cancelActiveSchedule: () => Promise<void>;
  rollbackToRevision: (targetRevisionNumber: number, commitMessage?: string) => Promise<boolean>;
  dismissConflict: () => void;

  saveDraftLocal: () => void;
  markDraftPersisted: (draftRevision?: number, savedAt?: string) => void;
  setNotice: (notice: EditorNotice | null) => void;
  clearNotice: () => void;
  setPreviewContextOverrides: (overrides: Record<string, unknown> | null) => void;
  resetActiveWorkspaceToDefault: () => void;
  resetStore: (initialSlug?: PageSlug) => void;
}

function buildInitialWorkspaceMeta(): Record<PageSlug, WorkspaceMetadata> {
  const out = {} as Record<PageSlug, WorkspaceMetadata>;
  for (const slug of PAGE_SLUGS) {
    out[slug] = {
      pageSlug: slug,
      status: 'PUBLISHED',
      draftRevision: 1,
      publishedRevisionNumber: 1,
      scheduledPublishAt: null,
      isDirty: false,
      lastSavedAt: null,
    };
  }
  return out;
}

function defaultCapabilities(): EditorCapabilities {
  return {
    isSuperAdmin: false,
    editorAllowAdminPublish: false,
    canSaveDraft: true,
    canSharePreview: true,
    canPublish: false,
  };
}

function isBlockAllowedOnPage(type: LayoutSection['type'], pageSlug: PageSlug): boolean {
  const reg = BLOCK_REGISTRY[type];
  if (!reg) return false;
  if (reg.allowedPages === 'all') return true;
  if (reg.allowedPages === 'home') return pageSlug === 'home';
  return pageSlug.startsWith('verb-');
}

function computeValidation(
  doc: HomepageLayoutDocument,
  previewContextOverrides: Record<string, unknown> | null,
): ValidationResult {
  const rawDyn = previewContextOverrides?.dynamicShelfItems as
    | Record<string, ResolvedCardData[]>
    | undefined;
  if (!rawDyn || typeof rawDyn !== 'object') {
    return validateHomepageLayoutDocument(doc);
  }
  const dynamicShelfCounts: Record<string, number> = {};
  for (const [secId, items] of Object.entries(rawDyn)) {
    if (Array.isArray(items)) {
      dynamicShelfCounts[secId] = items.length;
    }
  }
  return validateHomepageLayoutDocument(doc, { dynamicShelfCounts });
}

function dynamicRuleQueryKey(section: LayoutSection | undefined): string | null {
  if (!section || section.type !== 'custom-shelf' || section.dataMode !== 'dynamic') {
    return null;
  }
  if (!section.dynamicRule) return 'none';
  const { fallbackItems: _ignored, ...queryRule } = section.dynamicRule;
  return JSON.stringify(queryRule);
}

function pruneStaleDynamicPreviews(
  previewContextOverrides: Record<string, unknown> | null,
  prevDoc: HomepageLayoutDocument,
  nextDoc: HomepageLayoutDocument,
  pruneChangedRules: boolean,
): Record<string, unknown> | null {
  const rawDyn = previewContextOverrides?.dynamicShelfItems as
    | Record<string, ResolvedCardData[]>
    | undefined;
  if (!rawDyn || typeof rawDyn !== 'object') return previewContextOverrides;

  const prevById = new Map(prevDoc.sections.map((s) => [s.id, s]));
  const nextById = new Map(nextDoc.sections.map((s) => [s.id, s]));

  let changed = false;
  const nextDyn: Record<string, ResolvedCardData[]> = {};

  for (const [secId, items] of Object.entries(rawDyn)) {
    const prevSec = prevById.get(secId);
    const nextSec = nextById.get(secId);

    // Leave previews belonging to other workspaces untouched
    if (!prevSec && !nextSec) {
      nextDyn[secId] = items;
      continue;
    }

    // Section deleted or switched away from dynamic mode -> prune
    if (!nextSec || nextSec.type !== 'custom-shelf' || nextSec.dataMode !== 'dynamic') {
      changed = true;
      continue;
    }

    // On undo/redo, prune if the dynamic query rule changed vs the prior snapshot
    if (pruneChangedRules && dynamicRuleQueryKey(prevSec) !== dynamicRuleQueryKey(nextSec)) {
      changed = true;
      continue;
    }

    nextDyn[secId] = items;
  }

  if (!changed) return previewContextOverrides;
  return {
    ...previewContextOverrides,
    dynamicShelfItems: nextDyn,
  };
}

function sectionHasSlot(section: LayoutSection | undefined, slotId: string | null): boolean {
  if (!section || !slotId) return false;
  if (section.type === 'custom-shelf') {
    if (section.manualItems.some((s) => s.slotId === slotId)) return true;
    if (section.dynamicRule?.fallbackItems.some((s) => s.slotId === slotId)) return true;
    return false;
  }
  if (section.type === 'verb-canonical-shelf') {
    return section.items.some((s) => s.slotId === slotId);
  }
  return false;
}

function resetOverrideField(
  overrides: CardOverride | undefined,
  field: keyof CardOverride | 'all',
): CardOverride | null {
  const current = overrides ?? {};
  if (field === 'all') {
    if (Object.keys(current).length === 0) return null;
    return {};
  }
  if (!Object.prototype.hasOwnProperty.call(current, field)) {
    return null;
  }
  const next: CardOverride = { ...current };
  delete next[field];
  return next;
}

function reorderArrayByIds<T>(
  items: T[],
  getId: (item: T) => string,
  activeId: string,
  overId: string,
): T[] | null {
  if (!activeId || !overId || activeId === overId) return null;
  const fromIdx = items.findIndex((item) => getId(item) === activeId);
  const toIdx = items.findIndex((item) => getId(item) === overId);
  if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return null;
  const next = [...items];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

/**
 * Deep-clone a section with a fresh section `id` AND freshly generated `slotId`s
 * for every nested card slot (manualItems, dynamicRule.fallbackItems, canonical items).
 */
function cloneSectionWithFreshIds(section: LayoutSection): LayoutSection {
  const cloned = structuredClone(section);
  cloned.id = generateUuid();

  if (cloned.type === 'custom-shelf') {
    cloned.manualItems = cloned.manualItems.map((slot) => ({
      ...slot,
      slotId: generateUuid(),
    }));
    if (cloned.dynamicRule) {
      cloned.dynamicRule = {
        ...cloned.dynamicRule,
        fallbackItems: cloned.dynamicRule.fallbackItems.map((slot) => ({
          ...slot,
          slotId: generateUuid(),
        })),
      };
    }
  } else if (cloned.type === 'verb-canonical-shelf') {
    cloned.items = cloned.items.map((slot) => ({
      ...slot,
      slotId: generateUuid(),
    }));
  }

  return cloned;
}

function createInitialState(initialSlug: PageSlug = 'home') {
  const documentsBySlug = createAllDefaultWorkspaceDocuments();
  const savedDocumentsBySlug = { ...documentsBySlug };
  const present = documentsBySlug[initialSlug];
  const workspaceMetaBySlug = buildInitialWorkspaceMeta();
  return {
    activePageSlug: initialSlug,
    documentsBySlug,
    savedDocumentsBySlug,
    workspaceMetaBySlug,
    serverConnected: false,
    conflict: null as EditorConflictState | null,
    past: [] as HomepageLayoutDocument[],
    present,
    future: [] as HomepageLayoutDocument[],
    lastCoalesceKey: null as string | null,
    lastCoalesceAt: 0,
    selectedSectionId: present.sections[0]?.id ?? null,
    selectedSlotId: null as string | null,
    viewport: 'desktop' as ViewportPreset,
    canvasTheme: 'light' as CanvasTheme,
    canvasMode: 'wysiwyg' as CanvasMode,
    validation: validateHomepageLayoutDocument(present),
    capabilities: defaultCapabilities(),
    previewContextOverrides: null as Record<string, unknown> | null,
    isSaving: false,
    notice: null as EditorNotice | null,
  };
}

export const useEditorStore = create<EditorStoreState>((set, get) => ({
  ...createInitialState('home'),

  selectWorkspace: (slug) => {
    const state = get();
    if (slug === state.activePageSlug) return;
    const nextDoc = state.documentsBySlug[slug] ?? createDefaultWorkspaceDocument(slug);
    set({
      activePageSlug: slug,
      past: [],
      present: nextDoc,
      future: [],
      lastCoalesceKey: null,
      lastCoalesceAt: 0,
      selectedSectionId: nextDoc.sections[0]?.id ?? null,
      selectedSlotId: null,
      validation: computeValidation(nextDoc, state.previewContextOverrides),
      notice: null,
    });
    if (state.serverConnected && !state.workspaceMetaBySlug[slug]?.isDirty) {
      void get().loadWorkspaceFromServer(slug).catch(() => {
        // fail-open to cached document
      });
    }
  },

  commitDocumentChange: (updater, options = {}) => {
    const state = get();
    const now = options.now ?? Date.now();
    const nextDoc = updater(state.present);
    if (nextDoc === state.present) return;

    const coalesceKey = options.coalesceKey ?? null;
    const shouldCoalesce =
      Boolean(coalesceKey) &&
      state.lastCoalesceKey === coalesceKey &&
      now - state.lastCoalesceAt < COALESCE_WINDOW_MS &&
      state.past.length > 0;

    let nextPast: HomepageLayoutDocument[];
    if (shouldCoalesce) {
      nextPast = state.past;
    } else {
      nextPast = [...state.past, state.present];
      if (nextPast.length > MAX_UNDO_HISTORY) {
        nextPast = nextPast.slice(nextPast.length - MAX_UNDO_HISTORY);
      }
    }

    const slug = state.activePageSlug;
    const prevMeta = state.workspaceMetaBySlug[slug];
    const isDirty = nextDoc !== state.savedDocumentsBySlug[slug];
    const nextPreviewOverrides = pruneStaleDynamicPreviews(
      state.previewContextOverrides,
      state.present,
      nextDoc,
      false,
    );

    set({
      past: nextPast,
      present: nextDoc,
      future: [],
      lastCoalesceKey: coalesceKey,
      lastCoalesceAt: coalesceKey ? now : 0,
      documentsBySlug: {
        ...state.documentsBySlug,
        [slug]: nextDoc,
      },
      workspaceMetaBySlug: {
        ...state.workspaceMetaBySlug,
        [slug]: {
          ...prevMeta,
          isDirty,
        },
      },
      previewContextOverrides: nextPreviewOverrides,
      validation: computeValidation(nextDoc, nextPreviewOverrides),
    });
  },

  updateSeoMeta: (patch, options) => {
    get().commitDocumentChange(
      (doc) => ({
        ...doc,
        seoMeta: {
          ...doc.seoMeta,
          ...patch,
        },
      }),
      options,
    );
  },

  updateSection: (sectionId, updater, options) => {
    get().commitDocumentChange(
      (doc) => {
        let changed = false;
        const sections = doc.sections.map((sec) => {
          if (sec.id !== sectionId) return sec;
          const nextSec = updater(sec as never);
          if (nextSec !== sec) {
            changed = true;
          }
          return nextSec;
        });
        return changed ? { ...doc, sections } : doc;
      },
      options,
    );
  },

  toggleSectionVisibility: (sectionId) => {
    get().updateSection(sectionId, (sec) => ({
      ...sec,
      visible: !sec.visible,
    }));
  },

  moveSection: (sectionId, direction) => {
    get().commitDocumentChange((doc) => {
      const idx = doc.sections.findIndex((s) => s.id === sectionId);
      if (idx === -1) return doc;
      const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= doc.sections.length) return doc;
      const sections = [...doc.sections];
      const [moved] = sections.splice(idx, 1);
      sections.splice(targetIdx, 0, moved);
      return { ...doc, sections };
    });
  },

  reorderSections: (activeId, overId) => {
    if (!activeId || !overId || activeId === overId) return;
    get().commitDocumentChange((doc) => {
      const reordered = reorderArrayByIds(doc.sections, (s) => s.id, activeId, overId);
      if (!reordered) return doc;
      return { ...doc, sections: reordered };
    });
  },

  reorderShelfSlots: (sectionId, activeSlotId, overSlotId, target = 'manual') => {
    if (!activeSlotId || !overSlotId || activeSlotId === overSlotId) return;
    get().updateSection(sectionId, (sec) => {
      if (sec.type === 'custom-shelf') {
        if (target === 'fallback') {
          if (!sec.dynamicRule) return sec;
          const reordered = reorderArrayByIds(
            sec.dynamicRule.fallbackItems,
            (s) => s.slotId,
            activeSlotId,
            overSlotId,
          );
          if (!reordered) return sec;
          return {
            ...sec,
            dynamicRule: {
              ...sec.dynamicRule,
              fallbackItems: reordered,
            },
          };
        }
        const reordered = reorderArrayByIds(
          sec.manualItems,
          (s) => s.slotId,
          activeSlotId,
          overSlotId,
        );
        if (!reordered) return sec;
        return { ...sec, manualItems: reordered };
      }

      if (sec.type === 'verb-canonical-shelf') {
        const sorted = [...sec.items].sort((a, b) => (a.sortOrder ?? 100) - (b.sortOrder ?? 100));
        const reordered = reorderArrayByIds(sorted, (s) => s.slotId, activeSlotId, overSlotId);
        if (!reordered) return sec;
        const normalized = reordered.map((item, idx) => ({
          ...item,
          sortOrder: (idx + 1) * 10,
        }));
        return { ...sec, items: normalized };
      }

      return sec;
    });
  },

  duplicateSection: (sectionId) => {
    const state = get();
    if (state.present.sections.length >= 30) return;
    const idx = state.present.sections.findIndex((s) => s.id === sectionId);
    if (idx === -1) return;

    const source = state.present.sections[idx];
    if (BLOCK_REGISTRY[source.type]?.singleton) return;

    const clone = cloneSectionWithFreshIds(source);
    state.commitDocumentChange((doc) => {
      const sections = [...doc.sections];
      sections.splice(idx + 1, 0, clone);
      return { ...doc, sections };
    });
    set({ selectedSectionId: clone.id, selectedSlotId: null });
  },

  removeSection: (sectionId) => {
    const state = get();
    if (state.present.sections.length <= 1) return;
    const idx = state.present.sections.findIndex((s) => s.id === sectionId);
    if (idx === -1) return;

    state.commitDocumentChange((doc) => ({
      ...doc,
      sections: doc.sections.filter((s) => s.id !== sectionId),
    }));

    const updated = get().present.sections;
    const nextSelected =
      state.selectedSectionId === sectionId
        ? updated[Math.min(idx, updated.length - 1)]?.id ?? null
        : state.selectedSectionId;
    set({ selectedSectionId: nextSelected, selectedSlotId: null });
  },

  addSection: (type, insertAfterId) => {
    const state = get();
    if (state.present.sections.length >= 30) return;
    if (!isBlockAllowedOnPage(type, state.activePageSlug)) return;
    const reg = BLOCK_REGISTRY[type];
    if (reg?.singleton && state.present.sections.some((s) => s.type === type)) {
      return;
    }

    const newSection = createDefaultSection(type);
    state.commitDocumentChange((doc) => {
      const sections = [...doc.sections];
      if (insertAfterId) {
        const idx = sections.findIndex((s) => s.id === insertAfterId);
        if (idx >= 0) {
          sections.splice(idx + 1, 0, newSection);
          return { ...doc, sections };
        }
      }
      sections.push(newSection);
      return { ...doc, sections };
    });
    set({ selectedSectionId: newSection.id, selectedSlotId: null });
  },

  addPinnedSlot: (sectionId, slot, target = 'manual', resolvedCard, options) => {
    const state = get();
    const targetSec = state.present.sections.find((s) => s.id === sectionId);
    if (!targetSec || targetSec.type !== 'custom-shelf') return null;

    if (target === 'manual') {
      if (targetSec.manualItems.length >= MAX_MANUAL_SLOTS) return null;
    } else {
      if (!targetSec.dynamicRule) return null;
      if (targetSec.dynamicRule.fallbackItems.length >= MAX_FALLBACK_SLOTS) return null;
    }

    const newSlot: PinnedCardSlot = {
      slotId: slot.slotId ?? generateUuid(),
      kind: slot.kind,
      refSlugOrId: slot.refSlugOrId,
      ...(slot.customUrl ? { customUrl: slot.customUrl } : {}),
      requiresLogin: Boolean(slot.requiresLogin),
      overrides: slot.overrides ? { ...slot.overrides } : {},
    };

    if (resolvedCard) {
      const prevOverrides = get().previewContextOverrides ?? {};
      const prevMap =
        (prevOverrides.resolvedCardsMap as Record<string, ResolvedCardData> | undefined) ?? {};
      const cardKey = `${newSlot.kind}:${newSlot.refSlugOrId}`;
      set({
        previewContextOverrides: {
          ...prevOverrides,
          resolvedCardsMap: {
            ...prevMap,
            [cardKey]: resolvedCard,
          },
        },
      });
    }

    get().updateSection(sectionId, (sec) => {
      if (sec.type !== 'custom-shelf') return sec;
      if (target === 'fallback') {
        if (!sec.dynamicRule || sec.dynamicRule.fallbackItems.length >= MAX_FALLBACK_SLOTS) {
          return sec;
        }
        return {
          ...sec,
          dynamicRule: {
            ...sec.dynamicRule,
            fallbackItems: [...sec.dynamicRule.fallbackItems, newSlot],
          },
        };
      }
      if (sec.manualItems.length >= MAX_MANUAL_SLOTS) return sec;
      return {
        ...sec,
        manualItems: [...sec.manualItems, newSlot],
      };
    });

    if (options?.selectAfterAdd ?? true) {
      set({ selectedSectionId: sectionId, selectedSlotId: newSlot.slotId });
    }
    return newSlot.slotId;
  },

  removePinnedSlot: (sectionId, slotId, target = 'manual') => {
    const state = get();
    state.updateSection(sectionId, (sec) => {
      if (sec.type !== 'custom-shelf') return sec;
      if (target === 'fallback') {
        if (!sec.dynamicRule) return sec;
        const nextItems = sec.dynamicRule.fallbackItems.filter((s) => s.slotId !== slotId);
        if (nextItems.length === sec.dynamicRule.fallbackItems.length) return sec;
        return {
          ...sec,
          dynamicRule: {
            ...sec.dynamicRule,
            fallbackItems: nextItems,
          },
        };
      }
      const nextItems = sec.manualItems.filter((s) => s.slotId !== slotId);
      if (nextItems.length === sec.manualItems.length) return sec;
      return { ...sec, manualItems: nextItems };
    });

    if (get().selectedSlotId === slotId) {
      set({ selectedSlotId: null });
    }
  },

  updatePinnedSlot: (sectionId, slotId, updater, options, target = 'manual') => {
    get().updateSection(
      sectionId,
      (sec) => {
        if (sec.type !== 'custom-shelf') return sec;
        if (target === 'fallback') {
          if (!sec.dynamicRule) return sec;
          let changed = false;
          const fallbackItems = sec.dynamicRule.fallbackItems.map((slot) => {
            if (slot.slotId !== slotId) return slot;
            const next = updater(slot);
            if (next !== slot) changed = true;
            return next;
          });
          return changed
            ? {
                ...sec,
                dynamicRule: {
                  ...sec.dynamicRule,
                  fallbackItems,
                },
              }
            : sec;
        }

        let changed = false;
        const manualItems = sec.manualItems.map((slot) => {
          if (slot.slotId !== slotId) return slot;
          const next = updater(slot);
          if (next !== slot) changed = true;
          return next;
        });
        return changed ? { ...sec, manualItems } : sec;
      },
      options,
    );
  },

  resetPinnedSlotOverride: (sectionId, slotId, field = 'all', target = 'manual') => {
    get().updatePinnedSlot(
      sectionId,
      slotId,
      (slot) => {
        const nextOverrides = resetOverrideField(slot.overrides, field);
        if (!nextOverrides) return slot;
        return { ...slot, overrides: nextOverrides };
      },
      undefined,
      target,
    );
  },

  addCanonicalSlot: (sectionId, slot, options) => {
    const state = get();
    const targetSec = state.present.sections.find((s) => s.id === sectionId);
    if (!targetSec || targetSec.type !== 'verb-canonical-shelf') return null;
    if (targetSec.items.length >= MAX_CANONICAL_SLOTS) return null;

    const maxSort = targetSec.items.reduce(
      (max, item) => Math.max(max, item.sortOrder ?? 0),
      0,
    );
    const newSlot: CanonicalShelfSlot = {
      slotId: slot.slotId ?? generateUuid(),
      ...(slot.shelfEntryId ? { shelfEntryId: slot.shelfEntryId } : {}),
      title: slot.title,
      url: slot.url,
      ...(slot.description !== undefined ? { description: slot.description } : {}),
      ...(slot.badge !== undefined ? { badge: slot.badge } : {}),
      isExternal: slot.isExternal ?? slot.url.startsWith('https://'),
      isActive: slot.isActive ?? true,
      requiresLogin: Boolean(slot.requiresLogin),
      sortOrder: slot.sortOrder ?? maxSort + 10,
      ...(slot.tagline !== undefined ? { tagline: slot.tagline } : {}),
      ...(slot.whyItMatters !== undefined ? { whyItMatters: slot.whyItMatters } : {}),
      linkStatus: slot.linkStatus ?? 'OK',
      ...(slot.linkStatusOverride !== undefined
        ? { linkStatusOverride: slot.linkStatusOverride }
        : {}),
      personaTags: slot.personaTags ? [...slot.personaTags] : [],
      personaWeight: slot.personaWeight ?? 0,
      personaHidden: slot.personaHidden ? [...slot.personaHidden] : [],
      overrides: slot.overrides ? { ...slot.overrides } : {},
    };

    state.updateSection(sectionId, (sec) => {
      if (sec.type !== 'verb-canonical-shelf' || sec.items.length >= MAX_CANONICAL_SLOTS) {
        return sec;
      }
      return { ...sec, items: [...sec.items, newSlot] };
    });

    if (options?.selectAfterAdd ?? true) {
      set({ selectedSectionId: sectionId, selectedSlotId: newSlot.slotId });
    }
    return newSlot.slotId;
  },

  removeCanonicalSlot: (sectionId, slotId) => {
    get().updateSection(sectionId, (sec) => {
      if (sec.type !== 'verb-canonical-shelf') return sec;
      const nextItems = sec.items.filter((s) => s.slotId !== slotId);
      if (nextItems.length === sec.items.length) return sec;
      return { ...sec, items: nextItems };
    });

    if (get().selectedSlotId === slotId) {
      set({ selectedSlotId: null });
    }
  },

  updateCanonicalSlot: (sectionId, slotId, updater, options) => {
    get().updateSection(
      sectionId,
      (sec) => {
        if (sec.type !== 'verb-canonical-shelf') return sec;
        let changed = false;
        const items = sec.items.map((slot) => {
          if (slot.slotId !== slotId) return slot;
          const next = updater(slot);
          if (next !== slot) changed = true;
          return next;
        });
        return changed ? { ...sec, items } : sec;
      },
      options,
    );
  },

  resetCanonicalSlotOverride: (sectionId, slotId, field = 'all') => {
    get().updateCanonicalSlot(sectionId, slotId, (slot) => {
      const nextOverrides = resetOverrideField(slot.overrides, field);
      if (!nextOverrides) return slot;
      return { ...slot, overrides: nextOverrides };
    });
  },

  setDynamicShelfPreview: (sectionId, items) => {
    const state = get();
    const prevOverrides = state.previewContextOverrides ?? {};
    const prevDynamic =
      (prevOverrides.dynamicShelfItems as Record<string, ResolvedCardData[]> | undefined) ?? {};
    const nextOverrides: Record<string, unknown> = {
      ...prevOverrides,
      dynamicShelfItems: {
        ...prevDynamic,
        [sectionId]: items,
      },
    };
    set({
      previewContextOverrides: nextOverrides,
      validation: computeValidation(state.present, nextOverrides),
    });
  },

  clearDynamicShelfPreview: (sectionId) => {
    const state = get();
    const prevOverrides = state.previewContextOverrides;
    const prevDynamic = prevOverrides?.dynamicShelfItems as
      | Record<string, ResolvedCardData[]>
      | undefined;
    if (!prevOverrides || !prevDynamic || !Object.prototype.hasOwnProperty.call(prevDynamic, sectionId)) {
      return;
    }
    const nextDynamic = { ...prevDynamic };
    delete nextDynamic[sectionId];
    const nextOverrides: Record<string, unknown> = {
      ...prevOverrides,
      dynamicShelfItems: nextDynamic,
    };
    set({
      previewContextOverrides: nextOverrides,
      validation: computeValidation(state.present, nextOverrides),
    });
  },

  undo: () => {
    const state = get();
    if (state.past.length === 0) return;
    const previous = state.past[state.past.length - 1];
    const nextPast = state.past.slice(0, -1);
    const nextFuture = [state.present, ...state.future].slice(0, MAX_UNDO_HISTORY);
    const slug = state.activePageSlug;
    const prevMeta = state.workspaceMetaBySlug[slug];
    const isDirty = previous !== state.savedDocumentsBySlug[slug];
    const nextSelectedSectionId = previous.sections.some((s) => s.id === state.selectedSectionId)
      ? state.selectedSectionId
      : previous.sections[0]?.id ?? null;
    const nextSelectedSection = previous.sections.find((s) => s.id === nextSelectedSectionId);
    const nextPreviewOverrides = pruneStaleDynamicPreviews(
      state.previewContextOverrides,
      state.present,
      previous,
      true,
    );

    set({
      past: nextPast,
      present: previous,
      future: nextFuture,
      lastCoalesceKey: null,
      lastCoalesceAt: 0,
      documentsBySlug: {
        ...state.documentsBySlug,
        [slug]: previous,
      },
      workspaceMetaBySlug: {
        ...state.workspaceMetaBySlug,
        [slug]: {
          ...prevMeta,
          isDirty,
        },
      },
      selectedSectionId: nextSelectedSectionId,
      selectedSlotId: sectionHasSlot(nextSelectedSection, state.selectedSlotId)
        ? state.selectedSlotId
        : null,
      previewContextOverrides: nextPreviewOverrides,
      validation: computeValidation(previous, nextPreviewOverrides),
    });
  },

  redo: () => {
    const state = get();
    if (state.future.length === 0) return;
    const [next, ...restFuture] = state.future;
    const nextPast = [...state.past, state.present].slice(-MAX_UNDO_HISTORY);
    const slug = state.activePageSlug;
    const prevMeta = state.workspaceMetaBySlug[slug];
    const isDirty = next !== state.savedDocumentsBySlug[slug];
    const nextSelectedSectionId = next.sections.some((s) => s.id === state.selectedSectionId)
      ? state.selectedSectionId
      : next.sections[0]?.id ?? null;
    const nextSelectedSection = next.sections.find((s) => s.id === nextSelectedSectionId);
    const nextPreviewOverrides = pruneStaleDynamicPreviews(
      state.previewContextOverrides,
      state.present,
      next,
      true,
    );

    set({
      past: nextPast,
      present: next,
      future: restFuture,
      lastCoalesceKey: null,
      lastCoalesceAt: 0,
      documentsBySlug: {
        ...state.documentsBySlug,
        [slug]: next,
      },
      workspaceMetaBySlug: {
        ...state.workspaceMetaBySlug,
        [slug]: {
          ...prevMeta,
          isDirty,
        },
      },
      selectedSectionId: nextSelectedSectionId,
      selectedSlotId: sectionHasSlot(nextSelectedSection, state.selectedSlotId)
        ? state.selectedSlotId
        : null,
      previewContextOverrides: nextPreviewOverrides,
      validation: computeValidation(next, nextPreviewOverrides),
    });
  },

  selectSection: (sectionId) => {
    set({ selectedSectionId: sectionId, selectedSlotId: null });
  },

  selectSlot: (sectionId, slotId) => {
    set({ selectedSectionId: sectionId, selectedSlotId: slotId });
  },

  setViewport: (viewport) => set({ viewport }),

  setCanvasTheme: (canvasTheme) => set({ canvasTheme }),

  toggleCanvasTheme: () =>
    set((s) => ({ canvasTheme: s.canvasTheme === 'light' ? 'dark' : 'light' })),

  setCanvasMode: (canvasMode) => set({ canvasMode }),

  setCapabilities: (patch) =>
    set((s) => {
      const merged = { ...s.capabilities, ...patch };
      merged.canPublish = merged.isSuperAdmin || merged.editorAllowAdminPublish;
      return { capabilities: merged };
    }),

  setEditorAllowAdminPublish: (allow) => {
    const state = get();
    if (!state.capabilities.isSuperAdmin) {
      set({
        notice: {
          design: 'Negative',
          text: 'Only a SuperAdmin can modify the Admin publish policy.',
        },
      });
      return;
    }

    const applyLocal = (nextAllow: boolean) =>
      set((s) => ({
        capabilities: {
          ...s.capabilities,
          editorAllowAdminPublish: nextAllow,
          canPublish: s.capabilities.isSuperAdmin || nextAllow,
        },
        notice: {
          design: 'Positive',
          text: nextAllow
            ? 'Direct publishing unlocked for all Admin users.'
            : 'Direct publishing restricted to SuperAdmin only.',
        },
      }));

    if (!state.serverConnected) {
      applyLocal(allow);
      return;
    }

    void setEditorPublishPolicy(allow)
      .then((caps) => {
        set({
          capabilities: {
            ...caps,
            canPublish: caps.isSuperAdmin || caps.editorAllowAdminPublish,
          },
          notice: {
            design: 'Positive',
            text: caps.editorAllowAdminPublish
              ? 'Direct publishing unlocked for all Admin users.'
              : 'Direct publishing restricted to SuperAdmin only.',
          },
        });
      })
      .catch((err) => {
        set({
          notice: {
            design: 'Negative',
            text: err instanceof Error ? err.message : String(err),
          },
        });
      });
  },

  bootstrapFromServer: async (initialSlug) => {
    try {
      const summaries = await listHomepageWorkspaces();
      if (!Array.isArray(summaries) || summaries.length === 0) return;

      const metaPatch: Record<PageSlug, WorkspaceMetadata> = {
        ...get().workspaceMetaBySlug,
      };
      for (const s of summaries) {
        if (!PAGE_SLUGS.includes(s.pageSlug)) continue;
        metaPatch[s.pageSlug] = {
          pageSlug: s.pageSlug,
          status: s.status,
          draftRevision: s.draftRevision,
          publishedRevisionNumber: s.publishedRevisionNumber,
          scheduledPublishAt: s.scheduledPublishAt,
          isDirty: false,
          lastSavedAt: s.draftUpdatedAt,
        };
      }

      set({
        serverConnected: true,
        workspaceMetaBySlug: metaPatch,
      });

      setCurationClientAdapter(createCapCurationAdapter());

      const targetSlug = initialSlug ?? get().activePageSlug;
      await get().loadWorkspaceFromServer(targetSlug);
    } catch {
      // Fail-open cleanly in standalone Vite dev / offline unit tests
    }
  },

  loadWorkspaceFromServer: async (slug) => {
    const bundle = await getHomepageEditorBundle(slug);
    const state = get();
    const nextOverrides: Record<string, unknown> = {
      ...(state.previewContextOverrides ?? {}),
      resolvedCardsMap: bundle.resolvedCardsMap,
      verbDefinitions: bundle.verbDefinitions,
      shelfDefinitions: bundle.shelfDefinitions,
      allShelfRows: bundle.allShelfRows,
    };

    const nextMeta: WorkspaceMetadata = {
      pageSlug: slug,
      status: bundle.workspace.status,
      draftRevision: bundle.workspace.draftRevision,
      publishedRevisionNumber: bundle.workspace.publishedRevisionNumber,
      scheduledPublishAt: bundle.workspace.scheduledPublishAt,
      isDirty: false,
      lastSavedAt: bundle.workspace.draftUpdatedAt,
    };

    const isTargetActive = state.activePageSlug === slug;
    set({
      serverConnected: true,
      conflict: null,
      capabilities: {
        isSuperAdmin: Boolean(bundle.capabilities.isSuperAdmin),
        editorAllowAdminPublish: Boolean(bundle.capabilities.editorAllowAdminPublish),
        canSaveDraft: bundle.capabilities.canSaveDraft !== false,
        canSharePreview: bundle.capabilities.canSharePreview !== false,
        canPublish: Boolean(
          bundle.capabilities.isSuperAdmin || bundle.capabilities.editorAllowAdminPublish,
        ),
      },
      documentsBySlug: {
        ...state.documentsBySlug,
        [slug]: bundle.draftDocument,
      },
      savedDocumentsBySlug: {
        ...state.savedDocumentsBySlug,
        [slug]: bundle.draftDocument,
      },
      workspaceMetaBySlug: {
        ...state.workspaceMetaBySlug,
        [slug]: nextMeta,
      },
      previewContextOverrides: nextOverrides,
      ...(isTargetActive
        ? {
            past: [],
            present: bundle.draftDocument,
            future: [],
            selectedSectionId: bundle.draftDocument.sections[0]?.id ?? null,
            selectedSlotId: null,
            validation: computeValidation(bundle.draftDocument, nextOverrides),
          }
        : {}),
    });
  },

  reloadActiveWorkspaceFromServer: async () => {
    const slug = get().activePageSlug;
    try {
      await get().loadWorkspaceFromServer(slug);
      set({
        conflict: null,
        notice: {
          design: 'Information',
          text: `Reloaded latest server draft for "${slug}".`,
        },
      });
    } catch (err) {
      set({
        conflict: null,
        notice: {
          design: 'Negative',
          text: `Failed to reload server draft: ${err instanceof Error ? err.message : String(err)}`,
        },
      });
    }
  },

  saveDraft: async (options = {}) => {
    const state = get();
    const slug = state.activePageSlug;
    if (!state.serverConnected) {
      state.saveDraftLocal();
      return true;
    }

    const meta = state.workspaceMetaBySlug[slug];
    set({ isSaving: true });
    try {
      const res = await saveHomepageDraft({
        pageSlug: slug,
        document: state.present,
        expectedDraftRevision: meta.draftRevision,
        createSnapshot: Boolean(options.createSnapshot),
        commitMessage: options.commitMessage,
      });
      get().markDraftPersisted(res.draftRevision, res.draftUpdatedAt);
      set({
        isSaving: false,
        notice: {
          design: 'Positive',
          text: `Saved draft revision r${res.draftRevision} for "${slug}".`,
        },
      });
      return true;
    } catch (err) {
      set({ isSaving: false });
      if (err instanceof ConflictError) {
        set({
          conflict: { pageSlug: slug, message: err.message },
        });
        return false;
      }
      set({
        notice: {
          design: 'Negative',
          text: `Save failed: ${err instanceof Error ? err.message : String(err)}`,
        },
      });
      return false;
    }
  },

  runServerValidation: async () => {
    const state = get();
    if (!state.serverConnected) return;
    try {
      const res = await validateHomepageLayout(state.activePageSlug, state.present);
      set({
        validation: {
          valid: res.valid,
          canPublish: res.canPublish,
          errorCount: res.errorCount,
          warningCount: res.warningCount,
          diagnostics: res.diagnostics,
        },
        notice: {
          design: res.canPublish ? 'Positive' : 'Negative',
          text: res.canPublish
            ? 'Server link and guardrail verification passed.'
            : `Server validation found ${res.errorCount} blocking error(s).`,
        },
      });
    } catch (err) {
      set({
        notice: {
          design: 'Negative',
          text: `Server validation failed: ${err instanceof Error ? err.message : String(err)}`,
        },
      });
    }
  },

  publishActiveWorkspace: async (commitMessage) => {
    const state = get();
    const slug = state.activePageSlug;
    if (!state.serverConnected) {
      set({
        notice: {
          design: 'Positive',
          text: `Workspace "${slug}" validated locally (connect to CAP backend to publish live).`,
        },
      });
      return true;
    }

    // Save dirty edits first so the server publishes the exact canvas document
    if (state.workspaceMetaBySlug[slug]?.isDirty) {
      const saved = await get().saveDraft({ commitMessage });
      if (!saved) return false;
    }

    const latestMeta = get().workspaceMetaBySlug[slug];
    try {
      const res = await publishHomepageLayout({
        pageSlug: slug,
        expectedDraftRevision: latestMeta.draftRevision,
        commitMessage,
      });
      set((s) => ({
        workspaceMetaBySlug: {
          ...s.workspaceMetaBySlug,
          [slug]: {
            ...s.workspaceMetaBySlug[slug],
            status: 'PUBLISHED',
            publishedRevisionNumber: res.publishedRevisionNumber,
            scheduledPublishAt: null,
            isDirty: false,
          },
        },
        notice: {
          design: 'Positive',
          text: `Published "${slug}" live as revision #${res.publishedRevisionNumber} (${res.pageKey}).`,
        },
      }));
      return true;
    } catch (err) {
      if (err instanceof ConflictError) {
        set({ conflict: { pageSlug: slug, message: err.message } });
        return false;
      }
      throw err;
    }
  },

  scheduleActiveWorkspace: async ({ publishAt, unpublishAt, commitMessage }) => {
    const state = get();
    const slug = state.activePageSlug;
    if (!state.serverConnected) {
      set({
        notice: {
          design: 'Information',
          text: `Scheduled "${slug}" locally for ${publishAt}.`,
        },
      });
      return true;
    }

    if (state.workspaceMetaBySlug[slug]?.isDirty) {
      const saved = await get().saveDraft({ commitMessage });
      if (!saved) return false;
    }

    const latestMeta = get().workspaceMetaBySlug[slug];
    try {
      const res = await scheduleHomepageLayout({
        pageSlug: slug,
        expectedDraftRevision: latestMeta.draftRevision,
        publishAt,
        unpublishAt,
        commitMessage,
      });
      set((s) => ({
        workspaceMetaBySlug: {
          ...s.workspaceMetaBySlug,
          [slug]: {
            ...s.workspaceMetaBySlug[slug],
            status: 'SCHEDULED',
            scheduledPublishAt: res.scheduledPublishAt,
          },
        },
        notice: {
          design: 'Positive',
          text: `Scheduled "${slug}" (revision #${res.scheduledRevisionNumber}) for ${res.scheduledPublishAt}.`,
        },
      }));
      return true;
    } catch (err) {
      if (err instanceof ConflictError) {
        set({ conflict: { pageSlug: slug, message: err.message } });
        return false;
      }
      throw err;
    }
  },

  cancelActiveSchedule: async () => {
    const state = get();
    const slug = state.activePageSlug;
    if (!state.serverConnected) return;
    const summary = await cancelHomepageSchedule(slug);
    set((s) => ({
      workspaceMetaBySlug: {
        ...s.workspaceMetaBySlug,
        [slug]: {
          ...s.workspaceMetaBySlug[slug],
          status: summary.status,
          scheduledPublishAt: summary.scheduledPublishAt,
        },
      },
      notice: {
        design: 'Information',
        text: `Cancelled scheduled launch for "${slug}".`,
      },
    }));
  },

  rollbackToRevision: async (targetRevisionNumber, commitMessage) => {
    const state = get();
    const slug = state.activePageSlug;
    if (!state.serverConnected) return false;

    const res = await rollbackHomepageLayout({
      pageSlug: slug,
      targetRevisionNumber,
      commitMessage,
    });
    await get().loadWorkspaceFromServer(slug);
    set({
      notice: {
        design: 'Positive',
        text: `Rolled back "${slug}" to revision #${targetRevisionNumber} (live as #${res.publishedRevisionNumber}).`,
      },
    });
    return true;
  },

  dismissConflict: () => set({ conflict: null }),

  saveDraftLocal: () => {
    const state = get();
    const slug = state.activePageSlug;
    set({
      notice: {
        design: 'Information',
        text: `Draft changes for "${slug}" are held in session memory (offline mode).`,
      },
    });
  },

  markDraftPersisted: (draftRevision, savedAt) => {
    const state = get();
    const slug = state.activePageSlug;
    const prevMeta = state.workspaceMetaBySlug[slug];
    set({
      savedDocumentsBySlug: {
        ...state.savedDocumentsBySlug,
        [slug]: state.present,
      },
      workspaceMetaBySlug: {
        ...state.workspaceMetaBySlug,
        [slug]: {
          ...prevMeta,
          draftRevision: draftRevision ?? prevMeta.draftRevision + 1,
          isDirty: false,
          lastSavedAt: savedAt ?? new Date().toISOString(),
        },
      },
    });
  },

  setNotice: (notice) => set({ notice }),
  clearNotice: () => set({ notice: null }),
  setPreviewContextOverrides: (previewContextOverrides) => {
    const state = get();
    set({
      previewContextOverrides,
      validation: computeValidation(state.present, previewContextOverrides),
    });
  },

  resetActiveWorkspaceToDefault: () => {
    const state = get();
    const fresh = createDefaultWorkspaceDocument(state.activePageSlug);
    state.commitDocumentChange(() => fresh);
    set({
      selectedSectionId: fresh.sections[0]?.id ?? null,
      selectedSlotId: null,
    });
  },

  resetStore: (initialSlug = 'home') => {
    set(createInitialState(initialSlug));
  },
}));
