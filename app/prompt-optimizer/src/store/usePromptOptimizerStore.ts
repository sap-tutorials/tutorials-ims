import { create } from 'zustand';
import {
  analyzePrompt,
  fetchCatalog,
  fetchSession,
  optimizePrompt,
  type CatalogResponse,
  type JouleWizardSpec,
  type PromptOptimizationResult,
  type SessionInfo,
  type StarterTemplate,
  type TargetRuntime,
} from '../api/prompt-optimizer-api';
import {
  autoDetectFromPrompt,
  DEFAULT_DOMAINS,
  DEFAULT_GUARDRAILS,
  DEFAULT_PILLARS,
} from '../lib/auto-detect';
import {
  clearHistorySnapshots,
  listHistorySnapshots,
  saveHistorySnapshot,
  type PromptHistorySnapshot,
} from '../lib/history-db';

const DRAFT_STORAGE_KEY = 'sap-prompt-optimizer-draft-v1';

export const DEFAULT_JOULE_WIZARD: JouleWizardSpec = {
  solutionType: 'ai-agent',
  solutionName: '',
  identifier: '',
  businessOutcome: '',
  referenceDomain: 'Lead-to-Cash / Sales Order Management (SAP S/4HANA)',
  targetPersona: 'SAP Business Specialist',
  standardAgentName: '',
  positiveTriggers: [
    'Investigate status and exceptions for {{BUSINESS_OBJECT_ID}}',
    'Recommend next best action for {{BUSINESS_OBJECT_ID}}',
    'Summarize open policy blockers for {{BUSINESS_OBJECT_ID}}',
  ],
  negativeIntents: [
    'Unrelated HR payroll or IT helpdesk inquiries',
    'Direct database edits bypassing released SAP APIs',
  ],
  tools: ['CAP OData V4 Service', 'SAP Build Action Project'],
  groundingSource: 'sap-btp-document-grounding',
  authMode: 'principal-propagation',
  destinationVar: '{{BTP_DESTINATION_NAME}}',
  requireInputValidation: true,
  hitlEnabled: true,
  hitlThreshold: '{{APPROVAL_THRESHOLD_EUR}}',
  prePostHooks: '',
  outputFormat: 'Executive summary, key identifiers table, decision rationale, and explicit confirmation step',
};

interface PersistedDraft {
  rawPrompt: string;
  targetRuntime: TargetRuntime;
  domains: string[];
  pillars: string[];
  guardrails: string[];
  includeDeveloperMemory: boolean;
  jouleWizard: JouleWizardSpec;
}

function readPersistedDraft(): Partial<PersistedDraft> {
  try {
    if (typeof sessionStorage === 'undefined') return {};
    const raw = sessionStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Partial<PersistedDraft>;
  } catch {
    return {};
  }
}

export function saveDraftToSessionStorage(draft: PersistedDraft): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // ignore private browsing quota errors
  }
}

export interface PromptOptimizerState {
  // Session & catalog
  session: SessionInfo | null;
  catalog: CatalogResponse | null;
  bootstrapping: boolean;
  bootstrapError: string | null;

  // Draft & Facets
  rawPrompt: string;
  targetRuntime: TargetRuntime;
  domains: string[];
  pillars: string[];
  guardrails: string[];
  autoDetectedDomains: string[];
  autoDetectedPillars: string[];
  autoDetectedGuardrails: string[];
  deprecatedHints: Array<{ term: string; canonical: string }>;
  userTouchedFacets: boolean;
  includeDeveloperMemory: boolean;

  // Joule Studio 4-Step Wizard
  jouleWizard: JouleWizardSpec;
  jouleWizardStep: number;

  // Output & UI State
  result: PromptOptimizationResult | null;
  loadingMode: 'idle' | 'analyzing' | 'optimizing';
  errorMessage: string | null;
  toastMessage: string | null;
  outputFormat: 'markdown' | 'xml';
  activeRightTab: 'prompt' | 'joule-bundle' | 'diff' | 'citations';
  variableValues: Record<string, string>;

  // Modals & Local History
  starterDialogOpen: boolean;
  historyDrawerOpen: boolean;
  history: PromptHistorySnapshot[];
  diffBaselineSnapshotId: string | null; // null = compare against raw prompt

  // Actions
  bootstrap: () => Promise<void>;
  setRawPrompt: (prompt: string) => void;
  setTargetRuntime: (runtime: TargetRuntime) => void;
  toggleDomain: (id: string) => void;
  togglePillar: (id: string) => void;
  toggleGuardrail: (id: string) => void;
  setIncludeDeveloperMemory: (val: boolean) => void;
  updateJouleWizard: (patch: Partial<JouleWizardSpec>) => void;
  setJouleWizardStep: (step: number) => void;
  setOutputFormat: (fmt: 'markdown' | 'xml') => void;
  setActiveRightTab: (tab: 'prompt' | 'joule-bundle' | 'diff' | 'citations') => void;
  setVariableValue: (name: string, value: string) => void;
  resetVariableValues: () => void;
  setStarterDialogOpen: (open: boolean) => void;
  setHistoryDrawerOpen: (open: boolean) => void;
  setDiffBaselineSnapshotId: (id: string | null) => void;
  setToastMessage: (msg: string | null) => void;
  loadStarter: (starter: StarterTemplate) => void;
  runAnalyze: () => Promise<void>;
  runOptimize: () => Promise<void>;
  restoreHistorySnapshot: (snapshot: PromptHistorySnapshot) => void;
  clearHistory: () => Promise<void>;
  persistDraftNow: () => void;
}

const restored = readPersistedDraft();

export const usePromptOptimizerStore = create<PromptOptimizerState>((set, get) => ({
  session: null,
  catalog: {
    runtimes: [
      { id: 'coding-agent', label: 'AI Coding Agent', shortLabel: 'Coding Agent', description: '' },
      { id: 'joule-studio', label: 'Joule Studio', shortLabel: 'Joule Studio', description: '' },
      { id: 'architecture-qa', label: 'SAP Architecture Q&A', shortLabel: 'Architecture Q&A', description: '' },
    ],
    domains: DEFAULT_DOMAINS,
    pillars: DEFAULT_PILLARS,
    guardrails: DEFAULT_GUARDRAILS,
    jouleSolutionTypes: [],
    starters: [],
  },
  bootstrapping: false,
  bootstrapError: null,

  rawPrompt: restored.rawPrompt ?? '',
  targetRuntime: restored.targetRuntime ?? 'coding-agent',
  domains: restored.domains ?? [],
  pillars: restored.pillars ?? [],
  guardrails: restored.guardrails ?? ['clean-core-tier1', 'btp-destination-pp'],
  autoDetectedDomains: [],
  autoDetectedPillars: [],
  autoDetectedGuardrails: [],
  deprecatedHints: [],
  userTouchedFacets: Boolean(restored.domains?.length || restored.pillars?.length),
  includeDeveloperMemory: restored.includeDeveloperMemory ?? false,

  jouleWizard: { ...DEFAULT_JOULE_WIZARD, ...(restored.jouleWizard ?? {}) },
  jouleWizardStep: 1,

  result: null,
  loadingMode: 'idle',
  errorMessage: null,
  toastMessage: null,
  outputFormat: 'markdown',
  activeRightTab: 'prompt',
  variableValues: {},

  starterDialogOpen: false,
  historyDrawerOpen: false,
  history: [],
  diffBaselineSnapshotId: null,

  bootstrap: async () => {
    set({ bootstrapping: true, bootstrapError: null });
    try {
      const [session, history] = await Promise.all([fetchSession(), listHistorySnapshots()]);
      let catalog = get().catalog;
      if (session.featureEnabled) {
        try {
          catalog = await fetchCatalog();
        } catch {
          // keep default taxonomy options fail-open
        }
      }
      set({ session, catalog, history, bootstrapping: false });
    } catch (err) {
      set({
        bootstrapping: false,
        bootstrapError: err instanceof Error ? err.message : 'Failed to initialize Prompt Optimizer.',
      });
    }
  },

  persistDraftNow: () => {
    const s = get();
    saveDraftToSessionStorage({
      rawPrompt: s.rawPrompt,
      targetRuntime: s.targetRuntime,
      domains: s.domains,
      pillars: s.pillars,
      guardrails: s.guardrails,
      includeDeveloperMemory: s.includeDeveloperMemory,
      jouleWizard: s.jouleWizard,
    });
  },

  setRawPrompt: (prompt) => {
    const detected = autoDetectFromPrompt(prompt);
    const s = get();
    const nextDomains = s.userTouchedFacets ? s.domains : detected.domains;
    const nextPillars = s.userTouchedFacets ? s.pillars : detected.pillars;
    const nextGuardrails = s.userTouchedFacets
      ? s.guardrails
      : detected.guardrails.length > 0
        ? detected.guardrails
        : s.guardrails;

    set({
      rawPrompt: prompt,
      autoDetectedDomains: detected.domains,
      autoDetectedPillars: detected.pillars,
      autoDetectedGuardrails: detected.guardrails,
      deprecatedHints: detected.deprecatedHints,
      domains: nextDomains,
      pillars: nextPillars,
      guardrails: nextGuardrails,
    });
    get().persistDraftNow();
  },

  setTargetRuntime: (runtime) => {
    set((s) => ({
      targetRuntime: runtime,
      pillars:
        runtime === 'joule-studio' && !s.pillars.includes('joule-studio')
          ? [...s.pillars, 'joule-studio']
          : s.pillars,
      activeRightTab: runtime === 'joule-studio' && s.result?.jouleBundle ? 'joule-bundle' : s.activeRightTab,
    }));
    get().persistDraftNow();
  },

  toggleDomain: (id) => {
    set((s) => ({
      userTouchedFacets: true,
      domains: s.domains.includes(id) ? s.domains.filter((x) => x !== id) : [...s.domains, id],
    }));
    get().persistDraftNow();
  },

  togglePillar: (id) => {
    set((s) => ({
      userTouchedFacets: true,
      pillars: s.pillars.includes(id) ? s.pillars.filter((x) => x !== id) : [...s.pillars, id],
    }));
    get().persistDraftNow();
  },

  toggleGuardrail: (id) => {
    set((s) => ({
      userTouchedFacets: true,
      guardrails: s.guardrails.includes(id) ? s.guardrails.filter((x) => x !== id) : [...s.guardrails, id],
    }));
    get().persistDraftNow();
  },

  setIncludeDeveloperMemory: (val) => {
    set({ includeDeveloperMemory: val });
    get().persistDraftNow();
  },

  updateJouleWizard: (patch) => {
    set((s) => ({ jouleWizard: { ...s.jouleWizard, ...patch } }));
    get().persistDraftNow();
  },

  setJouleWizardStep: (step) => set({ jouleWizardStep: Math.min(4, Math.max(1, step)) }),
  setOutputFormat: (fmt) => set({ outputFormat: fmt }),
  setActiveRightTab: (tab) => set({ activeRightTab: tab }),

  setVariableValue: (name, value) =>
    set((s) => ({ variableValues: { ...s.variableValues, [name]: value } })),

  resetVariableValues: () => {
    const vars = get().result?.variables || [];
    const defaults: Record<string, string> = {};
    for (const v of vars) defaults[v.name] = v.defaultValue || '';
    set({ variableValues: defaults });
  },

  setStarterDialogOpen: (open) => set({ starterDialogOpen: open }),
  setHistoryDrawerOpen: (open) => set({ historyDrawerOpen: open }),
  setDiffBaselineSnapshotId: (id) => set({ diffBaselineSnapshotId: id }),
  setToastMessage: (msg) => set({ toastMessage: msg }),

  loadStarter: (starter) => {
    let parsedWizard: JouleWizardSpec = { ...DEFAULT_JOULE_WIZARD };
    if (starter.jouleWizardJson) {
      try {
        parsedWizard = { ...DEFAULT_JOULE_WIZARD, ...JSON.parse(starter.jouleWizardJson) };
      } catch {
        // keep default wizard
      }
    }
    const detected = autoDetectFromPrompt(starter.prompt);
    set({
      rawPrompt: starter.prompt,
      targetRuntime: starter.targetRuntime,
      domains: [...starter.domains],
      pillars: [...starter.pillars],
      guardrails: [...starter.guardrails],
      autoDetectedDomains: detected.domains,
      autoDetectedPillars: detected.pillars,
      autoDetectedGuardrails: detected.guardrails,
      deprecatedHints: detected.deprecatedHints,
      userTouchedFacets: true,
      jouleWizard: parsedWizard,
      jouleWizardStep: 1,
      starterDialogOpen: false,
      errorMessage: null,
    });
    get().persistDraftNow();
  },

  runAnalyze: async () => {
    const s = get();
    const effectivePrompt =
      s.rawPrompt.trim() ||
      (s.targetRuntime === 'joule-studio' ? s.jouleWizard.businessOutcome.trim() : '');
    if (!effectivePrompt) {
      set({ errorMessage: 'Enter a rough prompt or Joule Studio business outcome first.' });
      return;
    }

    set({ loadingMode: 'analyzing', errorMessage: null });
    try {
      const res = await analyzePrompt({
        prompt: effectivePrompt,
        targetRuntime: s.targetRuntime,
        domains: s.domains,
        pillars: s.pillars,
        guardrails: s.guardrails,
        jouleSolutionType: s.targetRuntime === 'joule-studio' ? s.jouleWizard.solutionType : undefined,
        jouleWizardJson: s.targetRuntime === 'joule-studio' ? JSON.stringify(s.jouleWizard) : undefined,
      });
      const defaults: Record<string, string> = {};
      for (const v of res.variables || []) {
        defaults[v.name] = s.variableValues[v.name] ?? v.defaultValue ?? '';
      }
      const snapshot: PromptHistorySnapshot = {
        id: `rev-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        version: (s.history[0]?.version ?? 0) + 1,
        createdAt: new Date().toISOString(),
        targetRuntime: res.targetRuntime,
        rawPrompt: effectivePrompt,
        optimizedPromptMarkdown: res.optimizedPromptMarkdown,
        synthesisMode: res.synthesisMode,
        qualityScoreTotal: res.qualityScore.total,
        result: res,
      };
      const updatedHistory = await saveHistorySnapshot(snapshot);
      set({
        result: res,
        variableValues: defaults,
        loadingMode: 'idle',
        history: updatedHistory,
        activeRightTab: res.targetRuntime === 'joule-studio' && res.jouleBundle ? 'joule-bundle' : 'prompt',
      });
    } catch (err) {
      set({
        loadingMode: 'idle',
        errorMessage: err instanceof Error ? err.message : 'Prompt analysis failed.',
      });
    }
  },

  runOptimize: async () => {
    const s = get();
    const effectivePrompt =
      s.rawPrompt.trim() ||
      (s.targetRuntime === 'joule-studio' ? s.jouleWizard.businessOutcome.trim() : '');
    if (!effectivePrompt) {
      set({ errorMessage: 'Enter a rough prompt or Joule Studio business outcome first.' });
      return;
    }

    // Preserve draft across XSUAA sign-in redirect if anonymous
    if (!s.session?.authenticated) {
      s.persistDraftNow();
      if (typeof window !== 'undefined') {
        window.location.href = `/signin?returnTo=${encodeURIComponent('/prompt-optimizer/')}`;
      }
      return;
    }

    set({ loadingMode: 'optimizing', errorMessage: null });
    try {
      const res = await optimizePrompt({
        prompt: effectivePrompt,
        targetRuntime: s.targetRuntime,
        domains: s.domains,
        pillars: s.pillars,
        guardrails: s.guardrails,
        includeDeveloperMemory: s.includeDeveloperMemory,
        jouleSolutionType: s.targetRuntime === 'joule-studio' ? s.jouleWizard.solutionType : undefined,
        jouleWizardJson: s.targetRuntime === 'joule-studio' ? JSON.stringify(s.jouleWizard) : undefined,
      });
      const defaults: Record<string, string> = {};
      for (const v of res.variables || []) {
        defaults[v.name] = s.variableValues[v.name] ?? v.defaultValue ?? '';
      }
      const snapshot: PromptHistorySnapshot = {
        id: `rev-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        version: (s.history[0]?.version ?? 0) + 1,
        createdAt: new Date().toISOString(),
        targetRuntime: res.targetRuntime,
        rawPrompt: effectivePrompt,
        optimizedPromptMarkdown: res.optimizedPromptMarkdown,
        synthesisMode: res.synthesisMode,
        qualityScoreTotal: res.qualityScore.total,
        result: res,
      };
      const updatedHistory = await saveHistorySnapshot(snapshot);
      set({
        result: res,
        variableValues: defaults,
        loadingMode: 'idle',
        history: updatedHistory,
        activeRightTab: res.targetRuntime === 'joule-studio' && res.jouleBundle ? 'joule-bundle' : 'prompt',
      });
    } catch (err) {
      set({
        loadingMode: 'idle',
        errorMessage: err instanceof Error ? err.message : 'AI prompt synthesis failed.',
      });
    }
  },

  restoreHistorySnapshot: (snapshot) => {
    const defaults: Record<string, string> = {};
    for (const v of snapshot.result.variables || []) {
      defaults[v.name] = v.defaultValue ?? '';
    }
    set({
      rawPrompt: snapshot.rawPrompt,
      targetRuntime: snapshot.targetRuntime,
      result: snapshot.result,
      variableValues: defaults,
      historyDrawerOpen: false,
      activeRightTab: snapshot.result.jouleBundle ? 'joule-bundle' : 'prompt',
    });
  },

  clearHistory: async () => {
    await clearHistorySnapshots();
    set({ history: [], diffBaselineSnapshotId: null });
  },
}));
