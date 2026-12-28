'use strict';

/**
 * Build the anonymous MCP discovery manifest served at `/.well-known/mcp.json`.
 *
 * Purpose (#agent-readiness): give agents a zero-auth way to discover that this
 * site speaks MCP, which anonymous tools exist, and where the authenticated tier
 * lives. This is METADATA ONLY — it advertises the already-anonymous SearchService
 * tier (`/mcp/search`, tools annotated `@requires:'any'`) and points to the
 * authenticated DeveloperService tier (`/mcp-auth/api`) via its OAuth
 * protected-resource metadata. It does NOT expose authenticated tool invocation
 * anonymously; the authed server entry carries no tool list and no `none` auth.
 *
 * Kept in sync by hand with:
 *   - srv/search-service-mcp.cds  (the three `@requires:'any'` functions)
 *   - srv/search-service.cds      (`@protocol … {kind:'mcp', path:'/mcp/search'}`)
 *   - approuter/xs-app.json        (`/mcp/*` authenticationType:none, `/mcp-auth/*` xsuaa)
 *   - approuter/lib/well-known-oauth.js (`/.well-known/oauth-protected-resource`)
 *
 * @param {{baseUrl: string}} opts
 * @returns {object} manifest
 */
function buildMcpManifest({ baseUrl } = {}) {
  const base = String(baseUrl || 'https://developers.sap.com').replace(/\/$/, '');
  return {
    name: 'SAP Developers MCP',
    description:
      'Model Context Protocol access to developers.sap.com. The "search" server is ' +
      'anonymous and public; the "api" server exposes authenticated tools behind OAuth.',
    documentation: 'https://modelcontextprotocol.io',
    servers: [
      {
        name: 'search',
        description:
          'Anonymous, public MCP tools over SAP tutorials, community events, and ' +
          'external channels. No authentication required.',
        url: `${base}/mcp/search`,
        transport: 'http',
        authentication: { type: 'none' },
        tools: [
          {
            name: 'get_tutorial_step',
            description:
              "Return a single published tutorial step in the requested format " +
              "(markdown by default, or html) plus metadata (step title, text " +
              "length, total steps, and — when the step declares a {time=…}/" +
              "{optional} heading attribute and format=markdown — timeMinutes/" +
              "optional). Optional variants parameter: a JSON-encoded preference " +
              "map (e.g. {\"runtime\":\"java\"}) that filters OPTION blocks in the " +
              "markdown so only the preferred variant's content is returned when " +
              "format=markdown. Public content.",
          },
          {
            name: 'search_events',
            description:
              'Search the public SAP community events catalog (CodeJams, Devtoberfest, ' +
              'TechEd, user groups), filterable by type/region and ordered by start date.',
          },
          {
            name: 'search_teched',
            description:
              'Search the public SAP TechEd 2026 session catalog, filterable by ' +
              'venue (Berlin/Virtual) and track, ordered by scheduled start.',
          },
          {
            name: 'search_channels',
            description:
              'Search the public external-channels catalog (SAP and community YouTube ' +
              'channels, blogs, podcasts, feeds), filterable by category/platform/owner.',
          },
          {
            name: 'semantic_search',
            description:
              'Semantic/vector search over the SAP developer content corpus (tutorials, ' +
              'concepts, external docs, TechEd sessions, and SAP Naming Center terminology). ' +
              'Expands old↔new SAP product names automatically. Send free-text; the server ' +
              'embeds it and returns scored content references — never raw vectors. ' +
              'Corpus-selectable, topK-capped.',
          },
          {
            name: 'lookup_sap_term',
            description:
              'Look up official SAP product, service, technology, or AI agent terminology ' +
              'from the SAP Naming Center catalog (canonical names, approved abbreviations, ' +
              'public definitions, and historical renames).',
          },
        ],
      },
      {
        name: 'abap',
        description:
          'Anonymous, stateless ABAP Cloud (Language Version 5, 2611/2702), CDS, and Managed RAP ' +
          'educational playground MCP server, surface-compatible with SAPSE.adt-vscode.',
        url: `${base}/mcp/abap`,
        transport: 'http',
        authentication: { type: 'none' },
        tools: [
          {
            name: 'abap_object_check',
            description: 'Syntax and ABAP Cloud Gatekeeper v5 validation with 1-click Quick Fixes.',
          },
          {
            name: 'abap_object_activate',
            description: 'Cross-file HIR lowering and VM bytecode compilation verification.',
          },
          {
            name: 'abap_unit_run_tests',
            description: 'Run FOR TESTING ABAP Unit classes (cl_abap_unit_assert).',
          },
          {
            name: 'abap_playground_run',
            description: 'Compile and execute ABAP Cloud, ABAP SQL, CDS, and Managed RAP against /DMO/*.',
          },
          {
            name: 'abap_playground_preview_entity',
            description: 'ADT F8 Data Preview on workspace CDS View Entities or /DMO/* tables.',
          },
        ],
      },
      {
        name: 'api',
        description:
          'Authenticated MCP tools (tutorial progress, personalized recommendations, ' +
          'and more). Requires an OAuth access token — see the protected-resource metadata.',
        url: `${base}/mcp-auth/api`,
        transport: 'http',
        authentication: {
          type: 'oauth2',
          protectedResourceMetadata: `${base}/.well-known/oauth-protected-resource`,
        },
      },
    ],
  };
}

export { buildMcpManifest };
