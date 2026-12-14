---
name: sap-tutorials-content
description: Read SAP developer tutorial content from the public developers.sap.com API — clean Markdown (.md), HTML, structured JSON, catalog/taxonomy/TechEd/channels feeds, signed provenance, installable skill bundles, and full-text/semantic search. Use when an agent needs to discover, fetch, verify, or search official SAP tutorials, missions, groups, or concepts without authentication.
---

# SAP tutorials — read-only content access

Fetch official SAP developer tutorial content directly from the public
production API. Everything here is **anonymous and read-only** — no login, no
token, no API key. It is the same content served at
[developers.sap.com](https://developers.sap.com).

Use this when you need to:
- discover what tutorials, missions, groups, concepts, channels, or TechEd sessions exist,
- pull the **source Markdown (`.md`)**, rendered HTML, or structured JSON of a specific tutorial,
- download a tutorial as an installable agent **Skill bundle** (`SKILL.md` + `verify.sh`) or check its **signed provenance** and freshness confidence,
- fetch the canonical tag taxonomy (`/build/tags`) when authoring or validating tutorials,
- search the catalog by keyword, semantic embedding, tag, or facet,
- or wire the content into an agent via the ready-made public MCP endpoint.

## Base URL

```
https://developers.sap.com
```

All paths below are relative to that host. Responses set `ETag` /
`Cache-Control`; honor them and avoid hammering — this is a shared public
service.

## Fastest starting points

- **`GET /llms.txt`** — a compact, LLM-oriented site map (plain text, ~4 KB).
  Read this first to orient. `GET /llms-full.txt` is the expanded version.
- **`GET /tutorials/{slug}.md`** — fetch any published tutorial directly as
  clean, token-efficient **Markdown** (or request `GET /tutorials/{slug}` with
  `Accept: text/markdown`).
- **`GET /build/catalog`** — the full catalog as JSON: missions, groups, and
  tutorials with slugs, titles, and relationships. (~700 KB.)

## Discover: catalog, navigation, taxonomy, feeds (JSON)

| Endpoint | Returns |
|---|---|
| `GET /build/catalog` | Full missions/groups/tutorials catalog |
| `GET /build/navigator` | Missions, groups, tutorial→mission/group mappings, checkpoints |
| `GET /build/slug-mapping` | slug → internal ID map |
| `GET /build/mission/{slug}` | One mission's structure (including branch/alt-group metadata) |
| `GET /build/tags` | Canonical tag taxonomy (`{ tags: string[] }`) — authoritative list for `primary_tag` and `tags` |
| `GET /build/glossary` | Published SAP Naming Center glossary & canonical product terminology |
| `GET /build/topics-gallery` | Topic gallery grouping |
| `GET /build/topic-clusters` | Knowledge-graph topic clusters |
| `GET /build/featured-topics` | Featured topics snapshot |
| `GET /build/concepts` | Published knowledge-graph concepts |
| `GET /build/channels` | Published external channels (SAP & community YouTube, blogs, podcasts, feeds) |
| `GET /build/teched` | SAP TechEd session catalog (tracks, venues, speakers, schedule) |
| `GET /tutorials/_nav.json` | Navigation metadata for all published tutorials |

## Read a specific tutorial (Markdown, HTML, JSON, Provenance, Skill Bundle)

Tutorial slugs are **lowercase canonical** (mixed-case requests 301-redirect).

| Endpoint | Returns |
|---|---|
| `GET /tutorials/{slug}.md` | **Clean Markdown** (recommended for LLMs/agents — lowest token cost) |
| `GET /tutorials/{slug}` with `Accept: text/markdown` | Same Markdown via HTTP content negotiation |
| `GET /tutorials/{slug}` | Rendered tutorial **HTML** (includes `Link: </tutorials/{slug}.md>; rel="alternate"; type="text/markdown"`) |
| `GET /tutorials/{slug}.model.json` | Structured **JSON** (legacy AEM `model.json` shape) |
| `GET /content/tutorials/{slug}` | Same HTML as `/tutorials/{slug}` (direct content prefix; also supports `.md`) |
| `GET /content/tutorials/{slug}/provenance` | Signed Ed25519 **JWS provenance envelope** (`{ jws, jwks_url }`) attesting `contentHash`, `sourceCommit`, `builtAt`, and freshness `confidence` (`high`/`medium`/`low`/`unknown`). Verify against `GET /.well-known/tutorial-provenance/jwks.json`. |
| `GET /content/tutorials/{slug}/skill` | Downloadable **ZIP skill bundle** (`<slug>-skill.zip`) containing `<slug>/SKILL.md` + executable `<slug>/verify.sh` generated from the tutorial's automated `AssertSpecs`. |

**Which format to pick:**
- Prefer **`.md`** (or the MCP `get_tutorial_step` tool with `format='markdown'`) when an AI agent is reading or reasoning over tutorial instructions.
- Prefer **`/content/tutorials/{slug}/skill`** when you want a self-verifying agent skill with a runnable `verify.sh` check script.
- Prefer **`.model.json`** when legacy tooling needs pre-parsed step objects, or **HTML** when inspecting exact browser rendering.

## Concepts & content pages (HTML & Graph JSON)

| Endpoint | Returns |
|---|---|
| `GET /concepts/` | Knowledge-graph concepts index |
| `GET /concepts/{slug}` | A single concept landing page (404 if not published) |
| `GET /graph/explore-data` | Bulk knowledge-graph JSON (nodes + edges + `generatedAt`, 5-min cache) |
| `GET /graph/path?from={slug}&to={slug}` | Shortest learning path between two tutorial/concept slugs |
| `GET /content/pages/{name}` | Content pages (browse, topics, verb landing pages) |
| `GET /sitemap.xml` | Sitemap |

## Search (OData v4 & GraphQL, anonymous)

The search service is anonymous and rate-limited by IP. OData base: `/search`.

| Endpoint | Returns |
|---|---|
| `GET /search/SearchableItems?$search=<q>&$top=20` | Ranked items (slug, title, description, tags, searchScore) |
| `GET /search/SearchableItems?$filter=<expr>` | Filtered items |
| `GET /search/Tags` | Available tags |
| `GET /search/$metadata` | **EDMX** service metadata (the schema for everything above) |

Typed OData **functions** (return structured shapes):

- `GET /search/search_tutorials(query='cap',experience='beginner',limit=10)`
- `GET /search/get_tutorial(slug='...')`
- `GET /search/get_tutorial_step(slug='...',stepNumber=1,format='markdown',variants='{"runtime":"java"}')`
- `GET /search/list_missions(limit=20)`
- `GET /search/get_mission(slug='...')`
- `GET /search/search_events(query='cap',eventType='codejam',region='EMEA',upcomingOnly=true,limit=10)`
- `GET /search/search_channels(query='cap',platform='YouTube',ownerScope='sap',limit=10)`
- `GET /search/search_teched(query='agent',venue='BERLIN',limit=10)`
- `GET /search/semantic_search(query='vector embeddings in HANA',corpus='tutorials',topK=5)`
- `GET /search/lookup_sap_term(query='Cloud Foundry runtime',limit=10)`
- `GET /search/getFacets(...)`

There is also a public GraphQL surface at `POST /graphql/public`.

Read `/search/$metadata` to confirm exact function parameter names and entity
shapes before constructing queries — do not guess field names.

## MCP endpoint (ready-made, anonymous)

The platform exposes a **public MCP server** over Streamable HTTP — no auth. This
is the easiest way to give any MCP-capable agent live tutorial search, step-by-step
markdown retrieval, and knowledge-graph traversal:

```
https://developers.sap.com/mcp/search      # search_tutorials, get_tutorial, get_tutorial_step, list_missions, get_mission, search_events, search_channels, search_teched, semantic_search, lookup_sap_term
https://developers.sap.com/mcp/homepage    # get_recent_news, get_recent_videos, get_news_detail
https://developers.sap.com/mcp/graph       # kg_prerequisites, kg_what_to_learn_next, kg_neighborhood, kg_shared_concepts, kg_search_concepts, kg_community, learningPath
```

For authenticated personal progress and PAT/OAuth setup, see the companion
[`sap-developers-mcp`](../sap-developers-mcp/SKILL.md) skill.

Add to **Claude Code**:

```bash
claude mcp add --transport http sap-tutorials https://developers.sap.com/mcp/search
```

Or in **Claude Desktop** / any MCP client config:

```json
{
  "mcpServers": {
    "sap-tutorials": {
      "type": "http",
      "url": "https://developers.sap.com/mcp/search"
    }
  }
}
```

Quick reachability check (expect a JSON or SSE `text/event-stream` response):

```bash
curl -sS -X POST https://developers.sap.com/mcp/search \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Conventions & etiquette

- **Read-only.** Nothing here mutates state. Do not attempt `POST`/`PUT` against
  content routes — the write/ops endpoints (`/content/publish/*`, `/content/rollback`,
  image ingest, admin/QA surfaces) require credentials and are not part of this
  public read surface.
- **Prefer `.md` for LLM reading.** Request `/tutorials/{slug}.md` or `get_tutorial_step(..., format='markdown')` to save tokens and preserve exact code fences and directives.
- **Cache-friendly.** Respect `ETag`/`Cache-Control`; send `If-None-Match` on
  repeat fetches. Batch discovery via `/build/catalog` once rather than crawling
  every tutorial.
- **Lowercase slugs.** Always lowercase a slug before requesting it.
- **Degrade gracefully.** A 404 means "not published" (or feature flag off for provenance/skill bundles); a 429 means you're being rate-limited — back off.
- **Machine discovery.** ORD documents are published under `/ord/*`, an A2A Agent Card at `/.well-known/agent-card.json` (with guide at `/.well-known/a2a-instructions.md`), and provenance public keys at `/.well-known/tutorial-provenance/jwks.json`.
