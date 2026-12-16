import { create } from 'zustand';
import {
  BLOCK_REGISTRY,
  createAllDefaultWorkspaceDocuments,
  createDefaultSection,
  createDefaultWorkspaceDocument,
  generateUuid,
  PAGE_SLUGS,
  validateHomepageLayoutDocument,
  type HomepageLayoutDocument,
  type LayoutSection,
  type PageSlug,
  type SeoMeta,
  type ValidationResult,
} from '@tutorials/homepage-layout';

export type ViewportPreset = 'desktop' | 'tablet' | 'mobile';
export type CanvasTheme = 'light' | 'dark';
export type CanvasMode = 'wysiwyg' | 'ssr-preview';
export type WorkspaceStatus = 'DRAFT_ONLY' | 'PUBLISHED' | 'SCHEDULED';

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

export interface EditorStoreState {
  activePageSlug: PageSlug;
  documentsBySlug: Record<PageSlug, HomepageLayoutDocument>;
  savedDocumentsBySlug: Record<PageSlug, HomepageLayoutDocument>;
  workspaceMetaBySlug: Record<PageSlug, WorkspaceMetadata>;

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

  // Optional runtime preview context overrides (wired from CAP getHomepageEditorBundle in PR 4)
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
  duplicateSection: (sectionId: string) => void;
  removeSection: (sectionId: string) => void;
  addSection: (type: LayoutSection['type'], insertAfterId?: string | null) => void;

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

  /**
   * PR 1 shell placeholder for Save Draft: informs the editor that CAP
   * persistence wires in PR 4 without falsely clearing `isDirty` (preserving
   * the `beforeunload` unsaved-changes guard).
   */
  saveDraftLocal: () => void;
  /**
   * Records a persisted draft checkpoint (invoked by PR 4 CAP `saveHomepageDraft`
   * on HTTP 200) and updates `savedDocumentsBySlug` so subsequent Undo/Redo
   * accurately recomputes `isDirty`.
   */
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
      validation: validateHomepageLayoutDocument(nextDoc),
      notice: null,
    });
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
      // Keep the checkpoint from the start of the typing burst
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
      validation: validateHomepageLayoutDocument(nextDoc),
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

  undo: () => {
    const state = get();
    if (state.past.length === 0) return;
    const previous = state.past[state.past.length - 1];
    const nextPast = state.past.slice(0, -1);
    const nextFuture = [state.present, ...state.future].slice(0, MAX_UNDO_HISTORY);
    const slug = state.activePageSlug;
    const prevMeta = state.workspaceMetaBySlug[slug];
    const isDirty = previous !== state.savedDocumentsBySlug[slug];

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
      selectedSectionId: previous.sections.some((s) => s.id === state.selectedSectionId)
        ? state.selectedSectionId
        : previous.sections[0]?.id ?? null,
      validation: validateHomepageLayoutDocument(previous),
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
      selectedSectionId: next.sections.some((s) => s.id === state.selectedSectionId)
        ? state.selectedSectionId
        : next.sections[0]?.id ?? null,
      validation: validateHomepageLayoutDocument(next),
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

  setEditorAllowAdminPublish: (allow) =>
    set((s) => {
      if (!s.capabilities.isSuperAdmin) {
        return {
          notice: {
            design: 'Negative',
            text: 'Only a SuperAdmin can modify the Admin publish policy.',
          },
        };
      }
      const nextCaps: EditorCapabilities = {
        ...s.capabilities,
        editorAllowAdminPublish: allow,
        canPublish: s.capabilities.isSuperAdmin || allow,
      };
      return {
        capabilities: nextCaps,
        notice: {
          design: 'Positive',
          text: allow
            ? 'Direct publishing unlocked for all Admin users.'
            : 'Direct publishing restricted to SuperAdmin only.',
        },
      };
    }),

  saveDraftLocal: () => {
    const state = get();
    const slug = state.activePageSlug;
    // Do NOT clear `isDirty` until real CAP persistence lands in PR 4 so the
    // browser `beforeunload` guard still protects unsaved edits on reload.
    set({
      notice: {
        design: 'Information',
        text: `Draft changes for "${slug}" are held in session memory. Backend CAP persistence (saveHomepageDraft) wires in PR 4.`,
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
  setPreviewContextOverrides: (previewContextOverrides) => set({ previewContextOverrides }),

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
