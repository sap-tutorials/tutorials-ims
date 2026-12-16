import type {
  CardBadge,
  ContentKind,
  DynamicShelfRule,
  ExperienceLevel,
  HomepageVerb,
  ResolvedCardData,
} from '@tutorials/homepage-layout';

export interface CuratableItem {
  kind: ContentKind;
  refSlugOrId: string;
  title: string;
  summary: string;
  href: string;
  badge?: CardBadge | null;
  thumbnail?: string;
  imageAlt?: string;
  isExternal?: boolean;
  requiresLogin?: boolean;
  verb?: HomepageVerb;
  experienceLevel?: ExperienceLevel;
  kgConceptSlugs: string[];
  kgCommunityId?: number;
  tags: string[];
  pagerank: number;
  completions: number;
  velocity: number;
  publishedAt: string;
}

export interface SearchCuratableContentParams {
  query?: string;
  kinds?: ContentKind[];
  kgConceptSlug?: string;
  verb?: HomepageVerb;
  tags?: string[];
  limit?: number;
}

export interface DynamicShelfPreviewResult {
  items: ResolvedCardData[];
  totalMatched: number;
  usedFallback: boolean;
  executionMs: number;
}

export interface ConceptSuggestion {
  slug: string;
  title: string;
  aliases?: string[];
  communityId?: number;
}

export interface CurationClientAdapter {
  searchCuratableContent(params: SearchCuratableContentParams): Promise<CuratableItem[]>;
  previewDynamicShelf(rule: DynamicShelfRule): Promise<DynamicShelfPreviewResult>;
  listConceptSuggestions(query?: string): Promise<ConceptSuggestion[]>;
}

export const DEFAULT_CONCEPT_SUGGESTIONS: readonly ConceptSuggestion[] = Object.freeze([
  {
    slug: 'sap-cap',
    title: 'SAP Cloud Application Programming Model (CAP)',
    aliases: ['cap', 'cds'],
    communityId: 101,
  },
  {
    slug: 'sap-joule',
    title: 'SAP Joule & Joule Studio',
    aliases: ['joule', 'ai-agents', 'business-ai'],
    communityId: 202,
  },
  {
    slug: 'abap-cloud',
    title: 'ABAP Cloud & RAP',
    aliases: ['abap', 'rap', 'clean-core'],
    communityId: 103,
  },
  {
    slug: 'sap-fiori',
    title: 'SAP Fiori & SAPUI5',
    aliases: ['ui5', 'fiori-elements'],
    communityId: 104,
  },
  {
    slug: 'sap-hana-cloud',
    title: 'SAP HANA Cloud & Knowledge Graph',
    aliases: ['hana', 'vector-engine', 'knowledge-graph'],
    communityId: 105,
  },
  {
    slug: 'sap-integration-suite',
    title: 'SAP Integration Suite',
    aliases: ['integration', 'event-mesh', 'api-management'],
    communityId: 106,
  },
  {
    slug: 'sap-btp',
    title: 'SAP Business Technology Platform (BTP)',
    aliases: ['btp', 'cloud-foundry', 'kyma'],
    communityId: 107,
  },
  {
    slug: 'sap-build',
    title: 'SAP Build',
    aliases: ['build-code', 'build-apps', 'build-process-automation'],
    communityId: 108,
  },
]);

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

export const DEFAULT_CURATABLE_CATALOG: readonly CuratableItem[] = Object.freeze([
  {
    kind: 'tutorial',
    refSlugOrId: 'cap-service-deploy',
    title: 'Build and Deploy a CAP Service on SAP BTP',
    summary: 'Create a Node.js CAP service with CDS models, Fiori Elements UI, and HANA Cloud persistence.',
    href: '/tutorials/cap-service-deploy/',
    badge: 'HANDS_ON',
    verb: 'BUILD',
    experienceLevel: 'beginner',
    kgConceptSlugs: ['sap-cap', 'sap-btp', 'sap-hana-cloud'],
    kgCommunityId: 101,
    tags: ['cap', 'nodejs', 'hana-cloud', 'cds'],
    pagerank: 0.96,
    completions: 18420,
    velocity: 92,
    publishedAt: daysAgoIso(18),
  },
  {
    kind: 'tutorial',
    refSlugOrId: 'joule-studio-agent-quickstart',
    title: 'Build Your First Business AI Agent in Joule Studio',
    summary: 'Design an intent-driven agent with grounded SAP tools, guardrails, and OData actions.',
    href: '/tutorials/joule-studio-agent-quickstart/',
    badge: 'NEW',
    verb: 'AI',
    experienceLevel: 'intermediate',
    kgConceptSlugs: ['sap-joule', 'sap-btp'],
    kgCommunityId: 202,
    tags: ['joule', 'ai-agents', 'genai'],
    pagerank: 0.94,
    completions: 9320,
    velocity: 99,
    publishedAt: daysAgoIso(7),
  },
  {
    kind: 'tutorial',
    refSlugOrId: 'abap-cloud-rap-clean-core',
    title: 'Develop a Clean-Core RAP Application with ABAP Cloud',
    summary: 'Use Tier-1 released APIs, CDS view entities, and behavior definitions on SAP BTP ABAP Environment.',
    href: '/tutorials/abap-cloud-rap-clean-core/',
    badge: 'UPDATED',
    verb: 'BUILD',
    experienceLevel: 'intermediate',
    kgConceptSlugs: ['abap-cloud', 'sap-btp'],
    kgCommunityId: 103,
    tags: ['abap-cloud', 'rap', 'clean-core'],
    pagerank: 0.91,
    completions: 14110,
    velocity: 84,
    publishedAt: daysAgoIso(40),
  },
  {
    kind: 'mission',
    refSlugOrId: 'mission-cap-full-stack',
    title: 'Full-Stack Cloud Development with SAP CAP & Fiori',
    summary: 'Guided mission path from local CDS modeling to multi-tenant SAP HANA Cloud deployment.',
    href: '/missions/mission-cap-full-stack/',
    badge: 'FEATURED',
    verb: 'LEARN',
    experienceLevel: 'beginner',
    kgConceptSlugs: ['sap-cap', 'sap-fiori', 'sap-btp'],
    kgCommunityId: 101,
    tags: ['cap', 'fiori', 'mission'],
    pagerank: 0.95,
    completions: 11250,
    velocity: 88,
    publishedAt: daysAgoIso(25),
  },
  {
    kind: 'mission',
    refSlugOrId: 'mission-joule-ai-foundation',
    title: 'Extend Enterprise Apps with SAP Business AI & Joule',
    summary: 'Combine SAP AI Core, HANA Cloud Vector Engine, and Joule Studio in an end-to-end mission.',
    href: '/missions/mission-joule-ai-foundation/',
    badge: 'FEATURED',
    verb: 'AI',
    experienceLevel: 'intermediate',
    kgConceptSlugs: ['sap-joule', 'sap-hana-cloud'],
    kgCommunityId: 202,
    tags: ['joule', 'vector-engine', 'ai-core'],
    pagerank: 0.93,
    completions: 6840,
    velocity: 95,
    publishedAt: daysAgoIso(12),
  },
  {
    kind: 'group',
    refSlugOrId: 'hana-knowledge-graph-essentials',
    title: 'SAP HANA Cloud Knowledge Graph & SPARQL Essentials',
    summary: 'Model RDF ontologies, ingest triples, and run hybrid SQL + SPARQL queries in HANA Cloud.',
    href: '/groups/hana-knowledge-graph-essentials/',
    badge: 'HANDS_ON',
    verb: 'MODEL',
    experienceLevel: 'advanced',
    kgConceptSlugs: ['sap-hana-cloud', 'sap-joule'],
    kgCommunityId: 105,
    tags: ['hana-cloud', 'knowledge-graph', 'sparql'],
    pagerank: 0.89,
    completions: 4120,
    velocity: 90,
    publishedAt: daysAgoIso(15),
  },
  {
    kind: 'blog',
    refSlugOrId: 'cap-10-whats-new',
    title: 'What Is New in SAP CAP 10 for Enterprise Developers',
    summary: 'Deep dive into CAP 10 scheduling, HCQL protocol support, and improved HANA draft cascades.',
    href: 'https://community.sap.com/t5/technology-blogs-by-sap/cap-10-whats-new/ba-p/13999001',
    badge: 'UPDATED',
    isExternal: true,
    verb: 'BUILD',
    experienceLevel: 'intermediate',
    kgConceptSlugs: ['sap-cap'],
    kgCommunityId: 101,
    tags: ['cap', 'release-notes', 'community'],
    pagerank: 0.86,
    completions: 3200,
    velocity: 82,
    publishedAt: daysAgoIso(10),
  },
  {
    kind: 'video',
    refSlugOrId: 'sap-developer-news-weekly',
    title: 'SAP Developer News — Weekly Engineering Roundup',
    summary: 'Developer Advocates cover the latest releases across CAP, UI5, ABAP Cloud, and Joule.',
    href: 'https://www.youtube.com/watch?v=sapdevnews',
    badge: 'LIVE',
    isExternal: true,
    verb: 'CONNECT',
    experienceLevel: 'beginner',
    kgConceptSlugs: ['sap-btp', 'sap-joule', 'sap-cap'],
    kgCommunityId: 107,
    tags: ['video', 'developer-news', 'advocates'],
    pagerank: 0.88,
    completions: 7900,
    velocity: 91,
    publishedAt: daysAgoIso(4),
  },
  {
    kind: 'event',
    refSlugOrId: 'sap-codejam-cap-ai',
    title: 'SAP CodeJam: Building AI-Enabled CAP Applications',
    summary: 'Free in-person community hands-on workshop led by SAP Developer Advocates.',
    href: '/connect/',
    badge: 'LIVE',
    verb: 'CONNECT',
    experienceLevel: 'beginner',
    kgConceptSlugs: ['sap-cap', 'sap-joule'],
    kgCommunityId: 101,
    tags: ['codejam', 'event', 'workshop'],
    pagerank: 0.84,
    completions: 2150,
    velocity: 86,
    publishedAt: daysAgoIso(6),
  },
  {
    kind: 'teched',
    refSlugOrId: 'teched-2026-ai-keynote-lab',
    title: 'SAP TechEd Hands-On Lab: Grounding Joule Agents with HANA Knowledge Graph',
    summary: 'Recorded TechEd jump-start session and GitHub exercises for enterprise AI architects.',
    href: '/teched/',
    badge: 'FEATURED',
    verb: 'AI',
    experienceLevel: 'advanced',
    kgConceptSlugs: ['sap-joule', 'sap-hana-cloud'],
    kgCommunityId: 202,
    tags: ['teched', 'joule', 'knowledge-graph'],
    pagerank: 0.92,
    completions: 5480,
    velocity: 94,
    publishedAt: daysAgoIso(22),
  },
  {
    kind: 'channel',
    refSlugOrId: 'sap-developers-youtube',
    title: 'SAP Developers Official Channel',
    summary: 'Live streams, Hands-on SAP Dev sessions, and deep-dive architecture walkthroughs.',
    href: '/channels/',
    badge: 'NEW',
    verb: 'CONNECT',
    experienceLevel: 'beginner',
    kgConceptSlugs: ['sap-btp', 'sap-cap', 'abap-cloud'],
    kgCommunityId: 107,
    tags: ['channel', 'streams', 'community'],
    pagerank: 0.82,
    completions: 4600,
    velocity: 78,
    publishedAt: daysAgoIso(35),
  },
  {
    kind: 'concept',
    refSlugOrId: 'sap-integration-suite',
    title: 'SAP Integration Suite Hub',
    summary: 'Event-driven integration, Cloud Integration flows, API Management, and Open Connectors.',
    href: '/concepts/sap-integration-suite/',
    badge: 'HIDDEN_GEM',
    verb: 'INTEGRATE',
    experienceLevel: 'intermediate',
    kgConceptSlugs: ['sap-integration-suite', 'sap-btp'],
    kgCommunityId: 106,
    tags: ['integration', 'event-mesh', 'apis'],
    pagerank: 0.87,
    completions: 5100,
    velocity: 75,
    publishedAt: daysAgoIso(50),
  },
  {
    kind: 'external_link',
    refSlugOrId: 'sap-btp-cockpit-operations',
    title: 'SAP BTP Operations & Cloud Transport Management Guide',
    summary: 'Configure multi-environment subaccounts, Cloud ALM monitoring, and automated MTA pipelines.',
    href: 'https://help.sap.com/docs/btp',
    badge: 'UPDATED',
    isExternal: true,
    requiresLogin: true,
    verb: 'OPERATE',
    experienceLevel: 'advanced',
    kgConceptSlugs: ['sap-btp'],
    kgCommunityId: 107,
    tags: ['btp', 'devops', 'alm', 'mta'],
    pagerank: 0.85,
    completions: 3900,
    velocity: 72,
    publishedAt: daysAgoIso(45),
  },
  {
    kind: 'tutorial',
    refSlugOrId: 'fiori-elements-flexible-programming',
    title: 'Extend SAP Fiori Elements with the Flexible Programming Model',
    summary: 'Add custom building blocks, OData V4 draft actions, and Horizon theming to Fiori apps.',
    href: '/tutorials/fiori-elements-flexible-programming/',
    badge: 'HANDS_ON',
    verb: 'BUILD',
    experienceLevel: 'intermediate',
    kgConceptSlugs: ['sap-fiori', 'sap-cap', 'sap-build'],
    kgCommunityId: 104,
    tags: ['fiori', 'ui5', 'odata-v4'],
    pagerank: 0.9,
    completions: 8650,
    velocity: 80,
    publishedAt: daysAgoIso(420),
  },
]);

export function curatableItemToResolvedCard(item: CuratableItem): ResolvedCardData {
  return {
    kind: item.kind,
    refSlugOrId: item.refSlugOrId,
    title: item.title,
    summary: item.summary,
    href: item.href,
    badge: item.badge ?? null,
    thumbnail: item.thumbnail,
    imageAlt: item.imageAlt,
    isExternal: item.isExternal ?? item.href.startsWith('https://'),
    requiresLogin: Boolean(item.requiresLogin),
  };
}

function matchesRuleFilters(item: CuratableItem, rule: DynamicShelfRule): boolean {
  if (rule.contentTypes.length > 0 && !rule.contentTypes.includes(item.kind)) {
    return false;
  }

  if (rule.kgConceptSlugs.length > 0) {
    const wanted = new Set(rule.kgConceptSlugs.map((s) => s.trim().toLowerCase()).filter(Boolean));
    if (wanted.size > 0) {
      const hasMatch = item.kgConceptSlugs.some((c) => wanted.has(c.toLowerCase()));
      if (!hasMatch) return false;
    }
  }

  if (rule.kgCommunityId !== undefined && Number.isInteger(rule.kgCommunityId)) {
    if (item.kgCommunityId !== rule.kgCommunityId) return false;
  }

  if (rule.tags.length > 0) {
    const wantedTags = new Set(rule.tags.map((t) => t.trim().toLowerCase()).filter(Boolean));
    if (wantedTags.size > 0) {
      const haystack = [...item.tags, ...item.kgConceptSlugs].map((t) => t.toLowerCase());
      if (!haystack.some((t) => wantedTags.has(t))) return false;
    }
  }

  if (rule.verb && item.verb !== rule.verb) {
    return false;
  }

  if (rule.experienceLevel && item.experienceLevel !== rule.experienceLevel) {
    return false;
  }

  return true;
}

function sortCuratableItems(items: CuratableItem[], sortBy: DynamicShelfRule['sortBy']): CuratableItem[] {
  return [...items].sort((a, b) => {
    switch (sortBy) {
      case 'recent':
        return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
      case 'completions':
        return b.completions - a.completions;
      case 'velocity':
        return b.velocity - a.velocity;
      case 'pagerank':
      default:
        return b.pagerank - a.pagerank;
    }
  });
}

export function createOfflineCurationAdapter(
  catalog: readonly CuratableItem[] = DEFAULT_CURATABLE_CATALOG,
  concepts: readonly ConceptSuggestion[] = DEFAULT_CONCEPT_SUGGESTIONS,
): CurationClientAdapter {
  return {
    async searchCuratableContent(params: SearchCuratableContentParams): Promise<CuratableItem[]> {
      const q = (params.query ?? '').trim().toLowerCase();
      const kinds = params.kinds && params.kinds.length > 0 ? new Set(params.kinds) : null;
      const concept = (params.kgConceptSlug ?? '').trim().toLowerCase();
      const tags = (params.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean);
      const limit = Math.max(1, Math.min(params.limit ?? 25, 100));

      const filtered = catalog.filter((item) => {
        if (kinds && !kinds.has(item.kind)) return false;
        if (params.verb && item.verb !== params.verb) return false;
        if (concept && !item.kgConceptSlugs.some((c) => c.toLowerCase() === concept)) {
          return false;
        }
        if (tags.length > 0) {
          const itemTags = new Set([...item.tags, ...item.kgConceptSlugs].map((t) => t.toLowerCase()));
          if (!tags.some((t) => itemTags.has(t))) return false;
        }
        if (q) {
          const blob = [
            item.title,
            item.summary,
            item.refSlugOrId,
            item.kind,
            ...item.kgConceptSlugs,
            ...item.tags,
          ]
            .join(' ')
            .toLowerCase();
          if (!blob.includes(q)) return false;
        }
        return true;
      });

      return sortCuratableItems(filtered, 'pagerank').slice(0, limit);
    },

    async previewDynamicShelf(rule: DynamicShelfRule): Promise<DynamicShelfPreviewResult> {
      const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const nowMs = Date.now();
      const baseMatched = catalog.filter((item) => matchesRuleFilters(item, rule));

      const freshMatched =
        rule.maxAgeDays > 0
          ? baseMatched.filter((item) => {
              const ageDays = (nowMs - Date.parse(item.publishedAt)) / 86_400_000;
              return ageDays <= rule.maxAgeDays;
            })
          : baseMatched;

      const limit = Math.max(1, Math.min(rule.limit || 6, 12));
      let usedFallback = false;
      let chosen = sortCuratableItems(freshMatched, rule.sortBy);

      if (chosen.length === 0) {
        if (rule.fallbackMode === 'relax_freshness' && baseMatched.length > 0) {
          chosen = sortCuratableItems(baseMatched, rule.sortBy);
          usedFallback = true;
        } else if (rule.fallbackMode === 'pinned_items' && rule.fallbackItems.length > 0) {
          usedFallback = true;
        }
      }

      const elapsed = Math.max(
        1,
        Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started),
      );

      return {
        items: chosen.slice(0, limit).map(curatableItemToResolvedCard),
        totalMatched: chosen.length,
        usedFallback,
        executionMs: elapsed,
      };
    },

    async listConceptSuggestions(query?: string): Promise<ConceptSuggestion[]> {
      const q = (query ?? '').trim().toLowerCase();
      if (!q) return [...concepts];
      return concepts.filter((c) => {
        const hay = [c.slug, c.title, ...(c.aliases ?? [])].join(' ').toLowerCase();
        return hay.includes(q);
      });
    },
  };
}

const defaultOfflineAdapter = createOfflineCurationAdapter();
let activeAdapter: CurationClientAdapter = defaultOfflineAdapter;

export function setCurationClientAdapter(adapter: CurationClientAdapter | null): void {
  activeAdapter = adapter ?? defaultOfflineAdapter;
}

export function getCurationClientAdapter(): CurationClientAdapter {
  return activeAdapter;
}

export function isUsingOfflineSampleCatalog(): boolean {
  return activeAdapter === defaultOfflineAdapter;
}

export function searchCuratableContent(
  params: SearchCuratableContentParams,
): Promise<CuratableItem[]> {
  return activeAdapter.searchCuratableContent(params);
}

export function previewDynamicShelf(rule: DynamicShelfRule): Promise<DynamicShelfPreviewResult> {
  return activeAdapter.previewDynamicShelf(rule);
}

export function listConceptSuggestions(query?: string): Promise<ConceptSuggestion[]> {
  return activeAdapter.listConceptSuggestions(query);
}
