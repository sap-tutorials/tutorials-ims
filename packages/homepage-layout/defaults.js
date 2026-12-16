// packages/homepage-layout/defaults.js
//
// Deterministic cold-start default layout documents for all 8 SAP Developers
// portal workspaces: Homepage (/) + 7 Verb Hubs (/learn/, /build/, /integrate/,
// /model/, /operate/, /ai/, /connect/) (#3474).
//
// Mirrors:
//   - hugo/content/_index.md + hugo/layouts/index.html
//   - hugo/content/<verb>/_index.md + hugo/layouts/verb/list.html
//   - hugo/content/ai/_index.md (structured editorial-callout — zero raw HTML)
//
// COLD-START SEED RULE (#3393): Used only to bootstrap empty workspaces or
// offline preview state — never overwrites saved admin drafts or published
// revisions on restart/redeploy.

import {
  CARD_BADGES,
  HOMEPAGE_LINK_STATUSES,
  HOMEPAGE_SHELF_KEYS,
  HomepageLayoutDocumentSchema,
  isSafeHref,
  KNOWN_PERSONA_TAGS,
  PAGE_SLUGS,
  PAGE_WORKSPACE_BY_SLUG,
} from './schema.js';

const VALID_BADGE_SET = new Set(CARD_BADGES);
const VALID_LINK_STATUS_SET = new Set(HOMEPAGE_LINK_STATUSES);
const VALID_PERSONA_TAG_SET = new Set(KNOWN_PERSONA_TAGS);

function clampStr(value, max) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

/**
 * Deterministic UUID generator scoped to seed fixtures so cold-start seeding
 * across environments produces stable IDs.
 * @param {number} pageIdx 1..8
 * @param {number} sectionIdx 1..99
 * @param {number} [slotIdx=0] 0..999
 */
function seedUuid(pageIdx, sectionIdx, slotIdx = 0) {
  const p = String(pageIdx).padStart(4, '0');
  const s = String(sectionIdx).padStart(4, '0');
  const i = String(slotIdx).padStart(12, '0');
  return `34740000-${p}-4000-8${s.slice(1)}-${i}`;
}

const VERB_PAGE_META = Object.freeze({
  'verb-learn': Object.freeze({
    pageIdx: 2,
    verbKey: 'LEARN',
    title: 'Learn',
    description:
      'For developers picking up SAP for the first time, or catching up on cloud + AI after years on-prem.',
    theme: 'sap-horizon-default',
    extraKind: 'curated-paths',
    starterItems: {
      START_HERE: [
        {
          title: 'Tutorial Navigator',
          url: '/tutorial-navigator/',
          isExternal: false,
          description: 'Browse and filter 1,400+ hands-on tutorials across all SAP topics',
        },
        {
          title: 'SAP Learning Journeys',
          url: 'https://learning.sap.com/learning-journeys',
          isExternal: true,
          description: 'Curated multi-course paths toward certifications and role mastery',
        },
        {
          title: 'New to Cloud SAP?',
          url: '/missions/',
          isExternal: false,
          description: 'Guided mission paths for developers moving from on-prem to cloud and AI',
        },
      ],
      REFERENCE: [
        {
          title: 'SAP Help Portal',
          url: 'https://help.sap.com',
          isExternal: true,
          description: 'Centralized product documentation for all SAP products',
        },
      ],
      TOOLS: [
        {
          title: 'BTP Free Tier Signup',
          url: 'https://cockpit.btp.cloud.sap',
          isExternal: true,
          description: 'Start building on SAP BTP with a free tier account',
        },
      ],
      KEEP_CURRENT: [
        {
          title: 'SAP Developer News',
          url: 'https://youtube.com/@sapdevs',
          isExternal: true,
          description: 'Weekly Friday show covering the latest developer news and tutorials',
        },
      ],
    },
  }),
  'verb-build': Object.freeze({
    pageIdx: 3,
    verbKey: 'BUILD',
    title: 'Build',
    description:
      'Ship apps and services on SAP Business AI Platform: CAP, ABAP Cloud, Fiori, UI5, and mobile',
    theme: 'sap-horizon-default',
    extraKind: null,
    starterItems: {
      START_HERE: [
        {
          title: 'SAP CAP',
          url: 'https://cap.cloud.sap',
          isExternal: true,
          description: 'Official docs for the Cloud Application Programming Model — Node.js + Java',
        },
        {
          title: 'ABAP Cloud + RAP',
          url: 'https://help.sap.com/docs/abap-cloud',
          isExternal: true,
          description: 'Clean-core ABAP development with RAP, ADT, and the BTP ABAP environment',
        },
        {
          title: 'Fiori / UI5',
          url: 'https://ui5.sap.com',
          isExternal: true,
          description: 'Enterprise UI framework and Fiori Elements floorplans',
        },
      ],
      REFERENCE: [
        {
          title: 'SAP Cloud SDK',
          url: 'https://sap.github.io/cloud-sdk/',
          isExternal: true,
          description: 'Type-safe clients for SAP APIs in TypeScript and Java',
        },
      ],
      TOOLS: [
        {
          title: 'SAP Development Tools',
          url: 'https://tools.hana.ondemand.com',
          isExternal: true,
          description: 'Eclipse ADT, CLI tools, and SDK downloads',
        },
      ],
      KEEP_CURRENT: [
        {
          title: 'SAP Tech Bytes',
          url: 'https://youtube.com/@sapdevs',
          isExternal: true,
          description: 'Short technical demos and deep dives from SAP Developer Advocates',
        },
      ],
    },
  }),
  'verb-integrate': Object.freeze({
    pageIdx: 4,
    verbKey: 'INTEGRATE',
    title: 'Integrate',
    description:
      'Connect SAP to non-SAP, expose business APIs, and orchestrate events across systems.',
    theme: 'sap-horizon-default',
    extraKind: null,
    starterItems: {
      START_HERE: [
        {
          title: 'SAP Business Accelerator Hub',
          url: 'https://api.sap.com',
          isExternal: true,
          description: 'Discover APIs, events, integration packages, and CDS models',
        },
        {
          title: 'SAP Integration Suite',
          url: 'https://help.sap.com/docs/integration-suite',
          isExternal: true,
          description: 'Cloud integration, API management, and event mesh documentation',
        },
      ],
      REFERENCE: [
        {
          title: 'SAP Integration Solution Advisory Methodology',
          url: 'https://help.sap.com/docs/integration-suite',
          isExternal: true,
          description: 'Patterns and governance for hybrid and cloud integrations',
        },
      ],
      TOOLS: [
        {
          title: 'Open Resource Discovery',
          url: 'https://open-resource-discovery.github.io/specification/',
          isExternal: true,
          description: 'Metadata discovery specification for SAP APIs and events',
        },
      ],
      KEEP_CURRENT: [
        {
          title: 'Integration Community Blogs',
          url: 'https://community.sap.com/t5/technology-blogs-by-sap/bg-p/sap-technology-blog-board',
          isExternal: true,
          description: 'Release highlights and architecture notes from SAP integration teams',
        },
      ],
    },
  }),
  'verb-model': Object.freeze({
    pageIdx: 5,
    verbKey: 'MODEL',
    title: 'Model',
    description:
      'Shape data as a product: HANA Cloud, Datasphere, Business Data Cloud, SAP Analytics Cloud.',
    theme: 'sap-horizon-default',
    extraKind: null,
    starterItems: {
      START_HERE: [
        {
          title: 'SAP HANA Cloud',
          url: 'https://help.sap.com/docs/hana-cloud',
          isExternal: true,
          description: 'Multi-model cloud database with Vector Engine and Knowledge Graph Engine',
        },
        {
          title: 'SAP Business Data Cloud',
          url: 'https://www.sap.com/products/data-cloud.html',
          isExternal: true,
          description: 'Unified data products across SAP Datasphere and SAP Analytics Cloud',
        },
      ],
      REFERENCE: [
        {
          title: 'SAP Datasphere Documentation',
          url: 'https://help.sap.com/docs/SAP_DATASPHERE',
          isExternal: true,
          description: 'Semantic data modeling, federation, and data marketplace docs',
        },
      ],
      TOOLS: [
        {
          title: 'SAP HANA Developer CLI',
          url: 'https://github.com/SAP-samples/hana-developer-cli-tool-example',
          isExternal: true,
          description: 'Command-line inspection, HDI, and vector/graph utilities for HANA Cloud',
        },
      ],
      KEEP_CURRENT: [
        {
          title: 'HANA & Data Management Updates',
          url: 'https://community.sap.com/t5/technology-blogs-by-sap/bg-p/sap-technology-blog-board',
          isExternal: true,
          description: 'Quarterly HANA Cloud QRC and Business Data Cloud release notes',
        },
      ],
    },
  }),
  'verb-operate': Object.freeze({
    pageIdx: 6,
    verbKey: 'OPERATE',
    title: 'Operate',
    description:
      'Run, deploy, secure, and govern what you build on SAP Business AI Platform.',
    theme: 'sap-horizon-default',
    extraKind: 'btp-service-catalog',
    starterItems: {
      START_HERE: [
        {
          title: 'SAP BTP Cockpit',
          url: 'https://cockpit.btp.cloud.sap',
          isExternal: true,
          requiresLogin: true,
          description: 'Manage global accounts, subaccounts, entitlements, and deployments',
        },
        {
          title: 'SAP Cloud ALM',
          url: 'https://help.sap.com/docs/cloud-alm',
          isExternal: true,
          description: 'Application lifecycle monitoring, alerting, and operations',
        },
      ],
      REFERENCE: [
        {
          title: 'SAP BTP Administrator Guide',
          url: 'https://help.sap.com/docs/btp/sap-business-technology-platform/administration',
          isExternal: true,
          description: 'Security, identity propagation, and Cloud Foundry / Kyma operations',
        },
      ],
      TOOLS: [
        {
          title: 'btp CLI',
          url: 'https://tools.hana.ondemand.com/#cloud',
          isExternal: true,
          description: 'Official CLI for SAP BTP account administration and automation',
        },
      ],
      KEEP_CURRENT: [
        {
          title: 'SAP BTP What’s New',
          url: 'https://help.sap.com/whats-new/cf0cb2cb149647329b5d02aa96303f56',
          isExternal: true,
          description: 'Continuously updated release notes for SAP BTP runtimes and services',
        },
      ],
    },
  }),
  'verb-ai': Object.freeze({
    pageIdx: 7,
    verbKey: 'AI',
    title: 'Extend with AI',
    description:
      'Build AI features on SAP Business AI Platform: Joule Studio agents, Intent-Based Development, AI Core, and RAG patterns.',
    theme: 'joule-purple-gradient',
    extraKind: null,
    starterItems: {
      START_HERE: [
        {
          title: 'Joule Studio Documentation',
          url: 'https://help.sap.com/docs/joule-studio',
          isExternal: true,
          description: 'Build AI agents, agent extensions, and MCP integrations on SAP Business AI Platform',
        },
        {
          title: 'SAP AI Core',
          url: 'https://help.sap.com/docs/sap-ai-core',
          isExternal: true,
          description: 'Generative AI Hub, orchestration, model serving, and grounding',
        },
      ],
      REFERENCE: [
        {
          title: 'Joule Studio: Creating AI Agents',
          url: 'https://btp-ai-bp.docs.sap/docs/technical-view/agentic-ai/concepts/joule-studio-ai-agents',
          isExternal: true,
          description: 'Canonical architecture and governance guide for Joule Studio agents',
        },
      ],
      TOOLS: [
        {
          title: 'Joule Studio CLI (@sap/joule-studio-cli)',
          url: 'https://www.npmjs.com/package/@sap/joule-studio-cli',
          isExternal: true,
          description: 'Local Intent-Based Development CLI and MCP bridge for coding agents',
        },
      ],
      KEEP_CURRENT: [
        {
          title: 'SAP AI Agent Hub',
          url: 'https://help.sap.com/docs/ai-agent-hub/sap-ai-agent-hub/sap-ai-agent-hub-overview',
          isExternal: true,
          description: 'Enterprise verification, governance, and lifecycle management for AI agents',
        },
      ],
    },
  }),
  'verb-connect': Object.freeze({
    pageIdx: 8,
    verbKey: 'CONNECT',
    title: 'Connect',
    description:
      'Stay current and connect with other SAP developers, advocates, and events.',
    theme: 'sap-horizon-default',
    extraKind: 'events-calendar',
    starterItems: {
      START_HERE: [
        {
          title: 'SAP Developer Advocates',
          url: '/developer-advocates/',
          isExternal: false,
          description: 'Meet the SAP Developer Advocates and explore their latest content',
        },
        {
          title: 'SAP TechEd',
          url: '/teched/',
          isExternal: false,
          description: 'Sessions, hands-on workshops, and schedules for SAP TechEd',
        },
      ],
      REFERENCE: [
        {
          title: 'SAP Community',
          url: 'https://community.sap.com',
          isExternal: true,
          description: 'Q&A forums, technical blogs, and SAP Community groups',
        },
      ],
      TOOLS: [
        {
          title: 'Developer Channels Directory',
          url: '/channels/',
          isExternal: false,
          description: 'Curated SAP and community videos, podcasts, and feeds',
        },
      ],
      KEEP_CURRENT: [
        {
          title: 'Devtoberfest',
          url: '/devtoberfest/',
          isExternal: false,
          description: 'Annual month-long developer celebration with tutorials, talks, and challenges',
        },
      ],
    },
  }),
});

/**
 * Structured editorial-callout migrated from hugo/content/ai/_index.md
 * (zero raw HTML — strictly typed pillars, comparison table, and quick links).
 */
export function createAiEditorialCalloutSection() {
  return {
    id: seedUuid(7, 2),
    type: 'editorial-callout',
    visible: true,
    personaTags: [],
    personaHidden: [],
    theme: 'joule-purple-gradient',
    heading: 'Featured: Building AI Agents with Joule Studio',
    leadText:
      'Joule Studio is SAP’s AI-native development environment for building agents, agent extensions, MCP servers, applications, and workflows on SAP Business AI Platform using Intent-Based Development (IBD).',
    stepsHeading: 'Intent-Based Development (IBD) in Six Phases',
    stepsOrPillars: [
      {
        stepNumber: '01',
        title: 'Intent',
        description:
          'Describe the expected business outcome in Guided mode; Joule Studio asks clarifying questions to lock scope.',
        href: 'https://ai4u-website.cfapps.eu10-004.hana.ondemand.com/ideation-agent',
      },
      {
        stepNumber: '02',
        title: 'Requirements',
        description:
          'Generates a Product Requirements Document (PRD) grounded in SAP Knowledge Graph and SAP Domain Models.',
      },
      {
        stepNumber: '03',
        title: 'Specification',
        description:
          'Translates the PRD into a technical blueprint and tool inventory grounded in your landscape via SAP LeanIX.',
      },
      {
        stepNumber: '04',
        title: 'Solution',
        description:
          'Generates the Python Agent2Agent (A2A) code, Agent Card, and MCP server integrations routed through Agent Gateway.',
      },
      {
        stepNumber: '05',
        title: 'Testing',
        description:
          'Generates unit tests and AI evals mapped directly to your PRD acceptance criteria.',
      },
      {
        stepNumber: '06',
        title: 'Deployment',
        description:
          'One-click deployment to the SAP-managed runtime (jl solution deploy), governed in SAP AI Agent Hub and monitored in SAP Cloud ALM.',
      },
    ],
    comparisonHeading: 'Choosing the Right Agent Path',
    comparisonRows: [
      {
        path: 'Joule Studio: Creating AI Agents (Recommended)',
        whenToChoose:
          'Building new custom agents with zero infrastructure ops, automatic Joule Work registration, and Knowledge Graph / LeanIX grounding.',
        guideLabel: 'Joule Studio: Creating AI Agents',
        guideHref:
          'https://btp-ai-bp.docs.sap/docs/technical-view/agentic-ai/concepts/joule-studio-ai-agents',
      },
      {
        path: 'Joule Studio: Extending AI Agents',
        whenToChoose:
          'Adding company-specific instructions, tools, or hooks to an SAP-delivered agent via clean-core extension.',
        guideLabel: 'Joule Studio: Extending AI Agents',
        guideHref:
          'https://btp-ai-bp.docs.sap/docs/technical-view/agentic-ai/concepts/joule-studio-extending-ai-agents',
      },
      {
        path: 'Pro-Code: Creating AI Agents',
        whenToChoose:
          'Building custom ReAct or LangGraph agents in Cloud Foundry or Kyma when you need custom UIs or non-default runtimes.',
        guideLabel: 'Pro-Code: Creating AI Agents',
        guideHref:
          'https://btp-ai-bp.docs.sap/docs/technical-view/agentic-ai/concepts/pro-code-ai-agents',
      },
      {
        path: 'Joule Studio (Classic Edition)',
        whenToChoose:
          'Maintaining existing content-based skills and agents already in production on the classic edition.',
        guideLabel: 'Joule Studio Classic',
        guideHref:
          'https://btp-ai-bp.docs.sap/docs/technical-view/agentic-ai/concepts/joule-agent-builder',
      },
    ],
    quickLinksHeading: 'Hands-On Tutorials & CodeJams',
    quickLinks: [
      {
        groupLabel: 'Extend an SAP-Delivered Agent',
        label: 'Use Joule Studio to Extend the AP Invoice Agent',
        href: '/tutorials/joule-studio-agent-extension/',
      },
      {
        groupLabel: 'End-to-End IBD Agents',
        label: 'Automated Processing of Balance Confirmations',
        href: '/tutorials/balance-confirmation-agent/',
      },
      {
        groupLabel: 'End-to-End IBD Agents',
        label: 'Budgeting Agent for Cost Center Increases',
        href: '/tutorials/budget-variance-agent/',
      },
      {
        groupLabel: 'End-to-End IBD Agents',
        label: 'Sales Goal Advisor Agent',
        href: '/tutorials/build-a-sales-goal-advisor-agent/',
      },
      {
        groupLabel: 'CodeJam Series',
        label: 'Start the 11-part Joule Studio CodeJam',
        href: '/tutorials/joule-studio-codejam-0-overview/',
      },
    ],
    footerNote:
      'Combine Joule Studio with SAP Joule, SAP AI Agent Hub, SAP AI Core & Generative AI Hub, SAP AI Launchpad, and SAP RPT-1.',
  };
}

/**
 * Maps a raw HomepageShelves row (from DB or starter defaults) into a valid
 * CanonicalShelfSlot object. Sanitizes legacy string lengths / persona tags
 * and returns `null` (never throwing) if a legacy row has an unusable URL or
 * missing title so a single bad DB row cannot crash cold-start seeding.
 *
 * @param {object} row
 * @param {number} pageIdx
 * @param {number} sectionIdx
 * @param {number} slotIdx
 * @param {(info: { reason: string, row: object }) => void} [onSkippedRow]
 */
function mapShelfRowToCanonicalSlot(row, pageIdx, sectionIdx, slotIdx, onSkippedRow) {
  if (!row || typeof row !== 'object') {
    onSkippedRow?.({ reason: 'non-object row', row });
    return null;
  }
  const title = clampStr(row.title, 120);
  if (!title) {
    onSkippedRow?.({ reason: 'missing title', row });
    return null;
  }
  const url = typeof row.url === 'string' ? row.url.trim() : '';
  if (!isSafeHref(url)) {
    onSkippedRow?.({ reason: `unsafe url "${url}"`, row });
    return null;
  }

  const description = clampStr(row.description, 280);
  const tagline = clampStr(row.tagline, 140);
  const whyItMatters = clampStr(row.whyItMatters, 800);
  const badge =
    row.badge === null
      ? null
      : typeof row.badge === 'string' && VALID_BADGE_SET.has(row.badge)
        ? row.badge
        : undefined;
  const linkStatus =
    typeof row.linkStatus === 'string' && VALID_LINK_STATUS_SET.has(row.linkStatus)
      ? row.linkStatus
      : 'UNKNOWN';
  const linkStatusOverride =
    row.linkStatusOverride === null
      ? null
      : typeof row.linkStatusOverride === 'string' &&
          VALID_LINK_STATUS_SET.has(row.linkStatusOverride)
        ? row.linkStatusOverride
        : undefined;
  const personaTags = Array.isArray(row.personaTags)
    ? row.personaTags.filter((t) => typeof t === 'string' && VALID_PERSONA_TAG_SET.has(t))
    : [];
  const personaHidden = Array.isArray(row.personaHidden)
    ? row.personaHidden.filter((t) => typeof t === 'string' && VALID_PERSONA_TAG_SET.has(t))
    : [];

  return {
    slotId: seedUuid(pageIdx, sectionIdx, slotIdx + 1),
    ...(row.ID ? { shelfEntryId: String(row.ID).slice(0, 64) } : {}),
    title,
    url,
    ...(description ? { description } : {}),
    ...(badge !== undefined ? { badge } : {}),
    isExternal: row.isExternal !== undefined ? Boolean(row.isExternal) : url.startsWith('https://'),
    isActive: row.isActive !== undefined ? Boolean(row.isActive) : true,
    requiresLogin: Boolean(row.requiresLogin),
    sortOrder: Number.isInteger(row.sortOrder) ? row.sortOrder : (slotIdx + 1) * 10,
    ...(tagline ? { tagline } : {}),
    ...(whyItMatters ? { whyItMatters } : {}),
    linkStatus,
    ...(linkStatusOverride !== undefined ? { linkStatusOverride } : {}),
    personaTags,
    personaWeight: Number.isInteger(row.personaWeight) ? row.personaWeight : 0,
    personaHidden,
    overrides: {},
  };
}

/**
 * Create the default layout document for the main Homepage (`/`).
 */
export function createDefaultHomeDocument() {
  const doc = {
    schemaVersion: 1,
    pageSlug: 'home',
    seoMeta: {
      title: 'SAP Developers',
      description:
        'Everything you need to build on SAP — tutorials, docs, APIs, and community in one place.',
    },
    sections: [
      {
        id: seedUuid(1, 1),
        type: 'announcement-strip',
        visible: true,
        personaTags: [],
        personaHidden: [],
        theme: 'sap-blue-deep',
        badgeText: 'EVENT',
        message: 'Join SAP Devtoberfest for hands-on tutorials, talks, and coding challenges.',
        ctaLabel: 'Explore Devtoberfest',
        ctaHref: '/devtoberfest/',
        dismissible: true,
        liveStatusSource: 'devtoberfest',
      },
      {
        id: seedUuid(1, 2),
        type: 'announcement-strip',
        visible: true,
        personaTags: [],
        personaHidden: [],
        theme: 'sap-sapphire-blue-pink',
        badgeText: 'SAP TECHED',
        message: 'Explore SAP TechEd sessions, hands-on workshops, and live schedules.',
        ctaLabel: 'View Schedule',
        ctaHref: '/teched/',
        dismissible: true,
        liveStatusSource: 'teched',
      },
      {
        id: seedUuid(1, 3),
        type: 'hero-banner',
        visible: true,
        personaTags: [],
        personaHidden: [],
        variant: 'compact-gateway',
        theme: 'sap-horizon-default',
        headline: 'SAP Developers',
        subtitle:
          'Everything you need to build on SAP — tutorials, docs, APIs, and community in one place.',
      },
      {
        id: seedUuid(1, 4),
        type: 'verb-spine',
        visible: true,
        personaTags: [],
        personaHidden: [],
      },
      {
        id: seedUuid(1, 5),
        type: 'for-you-row',
        visible: true,
        personaTags: [],
        personaHidden: [],
        heading: 'For you',
      },
      {
        id: seedUuid(1, 6),
        type: 'events-band',
        visible: true,
        personaTags: [],
        personaHidden: [],
        heading: 'Upcoming events',
        viewAllHref: '/connect/',
      },
      {
        id: seedUuid(1, 7),
        type: 'video-band',
        visible: true,
        personaTags: [],
        personaHidden: [],
        heading: 'Latest videos',
      },
      {
        id: seedUuid(1, 8),
        type: 'featured-topics-carousel',
        visible: true,
        personaTags: [],
        personaHidden: [],
        heading: 'Featured topics',
      },
      {
        id: seedUuid(1, 9),
        type: 'community-lane',
        visible: true,
        personaTags: [],
        personaHidden: [],
        heading: 'Community & news',
      },
      {
        id: seedUuid(1, 10),
        type: 'topic-clusters-band',
        visible: true,
        personaTags: [],
        personaHidden: [],
        heading: 'Explore by topic cluster',
      },
      {
        id: seedUuid(1, 11),
        type: 'directory-footer',
        visible: true,
        personaTags: [],
        personaHidden: [],
        showLoginLegend: true,
      },
    ],
  };

  return HomepageLayoutDocumentSchema.parse(doc);
}

/**
 * Create the default layout document for a Verb Hub workspace (`verb-*`).
 *
 * @param {string} pageSlug
 * @param {{ shelfRows?: Array<object> }} [options]
 */
export function createDefaultVerbDocument(pageSlug, options = {}) {
  const meta = VERB_PAGE_META[pageSlug];
  if (!meta) {
    throw new Error(`Unknown verb pageSlug: ${pageSlug}`);
  }

  const sections = [];
  let sectionIdx = 1;

  // 1. Verb Hero Banner
  sections.push({
    id: seedUuid(meta.pageIdx, sectionIdx++),
    type: 'hero-banner',
    visible: true,
    personaTags: [],
    personaHidden: [],
    variant: 'verb-header',
    theme: meta.theme,
    headline: meta.title,
    subtitle: meta.description,
    showVerbWhyItMatters: true,
  });

  // 2. /ai/ structured editorial callout migrated from hugo/content/ai/_index.md
  if (pageSlug === 'verb-ai') {
    sections.push(createAiEditorialCalloutSection());
    sectionIdx++;
  }

  // 3. The 4 canonical HomepageShelves sections (START_HERE, REFERENCE, TOOLS, KEEP_CURRENT)
  const externalRows = Array.isArray(options.shelfRows)
    ? options.shelfRows.filter((r) => r.verb === meta.verbKey)
    : null;

  for (const shelfKey of HOMEPAGE_SHELF_KEYS) {
    const thisSectionIdx = sectionIdx++;
    const rawRows =
      externalRows && externalRows.length > 0
        ? externalRows
            .filter((r) => r.shelf === shelfKey)
            .sort((a, b) => (a.sortOrder ?? 100) - (b.sortOrder ?? 100))
        : meta.starterItems[shelfKey] || [];

    sections.push({
      id: seedUuid(meta.pageIdx, thisSectionIdx),
      type: 'verb-canonical-shelf',
      visible: true,
      personaTags: [],
      personaHidden: [],
      shelfKey,
      variant: 'compact-link-list',
      density: 'comfortable',
      items: rawRows
        .map((row, idx) =>
          mapShelfRowToCanonicalSlot(row, meta.pageIdx, thisSectionIdx, idx, options.onSkippedRow),
        )
        .filter(Boolean),
    });
  }

  // 4. Optional specialized extra section (curated-paths, btp-service-catalog, events-calendar)
  if (meta.extraKind) {
    sections.push({
      id: seedUuid(meta.pageIdx, sectionIdx++),
      type: 'verb-extra-section',
      visible: true,
      personaTags: [],
      personaHidden: [],
      extraKind: meta.extraKind,
    });
  }

  const doc = {
    schemaVersion: 1,
    pageSlug,
    seoMeta: {
      title: meta.title,
      description: meta.description,
    },
    sections,
  };

  return HomepageLayoutDocumentSchema.parse(doc);
}

/**
 * Create a default layout document for any of the 8 supported page slugs.
 * @param {string} pageSlug
 * @param {{ shelfRows?: Array<object> }} [options]
 */
export function createDefaultWorkspaceDocument(pageSlug, options = {}) {
  if (!PAGE_WORKSPACE_BY_SLUG[pageSlug]) {
    throw new Error(`Unsupported homepage layout workspace: ${pageSlug}`);
  }
  if (pageSlug === 'home') {
    return createDefaultHomeDocument();
  }
  return createDefaultVerbDocument(pageSlug, options);
}

/**
 * Build a fresh map of all 8 default workspace documents keyed by `pageSlug`.
 * @param {{ shelfRows?: Array<object> }} [options]
 */
export function createAllDefaultWorkspaceDocuments(options = {}) {
  /** @type {Record<string, ReturnType<typeof createDefaultWorkspaceDocument>>} */
  const out = {};
  for (const slug of PAGE_SLUGS) {
    out[slug] = createDefaultWorkspaceDocument(slug, options);
  }
  return out;
}
