# MCP Server (Model Context Protocol)

**Status:** GA on DEV. Curated toolset shipped with #912. Adapter: `@cap-js/mcp@1.1.1`.

**Upstream reference:** [CAP MCP protocol adapter](https://cap.cloud.sap/docs/guides/protocols/mcp).

**See also:**
- End-user quickstart: [docs/end-users/mcp-quickstart.md](../../end-users/mcp-quickstart.md)
- Operator runbook: [docs/developers/operations/mcp-server.md](../operations/mcp-server.md)

---

## What is MCP?

MCP (Model Context Protocol) is a JSON-RPC 2.0 protocol for exposing tools, resources, and prompts to LLM clients (Claude Desktop, Claude Code, Cursor, custom agents). The CAP adapter `@cap-js/mcp` mounts a JSON-RPC endpoint per service and auto-generates:

1. `describe` — returns the service's CSN (entities, actions, functions, types). No arguments.
2. `query` — a generic CQN-`SELECT` tool. Arguments: `entity`, `select?`, `where?`, `top?`, `skip?`.
3. **Per-action/function tools** — one MCP tool per CDS action or function, because this project sets `cds.mcp.per_action_tool: true`. Each tool inherits the CDS signature verbatim.

The auto-generated tool shapes (`describe`, `query`) are documented at <https://cap.cloud.sap/docs/guides/protocols/mcp> — do not re-document them here.

## Base URLs

MCP is mounted per service (object-form `@protocol` with an explicit `mcp` path; always served over Streamable HTTP). Five services expose MCP in this project:

| Service                 | MCP endpoint (srv)  | Public prefix                         | Auth |
| ---                     | ---                 | ---                                   | --- |
| `SearchService`         | `/mcp/search`       | `/mcp/search`                         | Public |
| `HomepageService`       | `/mcp/homepage`     | `/mcp/homepage`; `/mcp-auth/homepage`, `/mcp-pat/homepage` for the personalised tools | Public (per-function `@requires: 'authenticated-user'` on `get_my_recommended_*`) |
| `KnowledgeGraphService` | `/mcp/graph`        | `/mcp/graph`                          | Public (admin actions carry their own `@requires`) |
| `DeveloperService`      | `/mcp/api`          | `/mcp-auth/api` (OAuth), `/mcp-pat/api` (PAT) | `authenticated-user` |
| `AdminService`          | `/mcp/admin`        | `/mcp-admin/*` (XSUAA + `Tutorial.MCP`) | `Admin` + per-tool scope |

The approuter exposes `/mcp/*` and `/mcp-pat/*` anonymously (the PAT is checked inside CAP), `/mcp-auth/*` anonymously at the approuter (bearer validated in the separate `tutorials-srv-mcp` app), and `/mcp-admin/*` with XSUAA. See [MCP Server Architecture](../architecture/mcp-server.md) for the route-to-backend map.

Local: `http://localhost:4004/mcp/search`.
DEV: `https://tutorials-approuter-dev.cfapps.eu10-005.hana.ondemand.com/mcp/search`.

Every enabled service also serves OData at the same base path (`/search`, `/homepage`, `/graph`). MCP is additive — the OData mount is untouched. This is why the service annotations look like `@protocol: ['odata', 'graphql', 'mcp']` and not `@mcp` alone. The `@mcp` single-protocol shortcut REPLACES the default OData mount; see [[cap-graphql-shortcut-replaces-odata]] in MEMORY.md and the callout comments in `srv/search-service.cds:18-22`.

## JSON-RPC envelope

Every tool invocation is a JSON-RPC 2.0 request with method `tools/call`:

```json
{
  "jsonrpc": "2.0",
  "id": "<any string or number>",
  "method": "tools/call",
  "params": {
    "name":      "<tool name>",
    "arguments": { "<arg>": "<value>" }
  }
}
```

Success response:

```json
{
  "jsonrpc": "2.0",
  "id": "<echo of request id>",
  "result": {
    "content": [ { "type": "text", "text": "<JSON-stringified return value>" } ]
  }
}
```

Error response (JSON-RPC error object):

```json
{
  "jsonrpc": "2.0",
  "id": "<echo>",
  "error": {
    "code":    -32602,
    "message": "Invalid params",
    "data":    { "details": "..." }
  }
}
```

Standard JSON-RPC codes: `-32700` parse error, `-32600` invalid request, `-32601` method not found, `-32602` invalid params, `-32603` internal error. CAP handler errors surface via `req.error()` and land in `error.data` (for example `{ code: 'KG_LOOKUP_FAILED', message: '...' }` from `kg_prerequisites`).

---

## Curated tools

Ten tools are curated in the CDS surfaces (five in `SearchService`, three in `HomepageService`, two in `KnowledgeGraphService`). Each also appears as an OData function at the same URL — the MCP wrapper reuses the CDS handler verbatim.

### 1. `search_tutorials`

**Purpose.** Fuzzy full-text search across published tutorials — returns slug + title + short snippet + tag list.

**Endpoint.** `/mcp/search`

| Argument     | Type            | Required | Notes |
| ---          | ---             | ---      | --- |
| `query`      | `String`        | no       | Natural-language search terms; word-boundary matched, stopword-filtered. |
| `tags`       | `array<String>` | no       | Exact-match filter on `primaryTag`. |
| `experience` | `String`        | no       | One of `'beginner'`, `'intermediate'`, `'advanced'`. |
| `limit`      | `Integer`       | no       | Default 10, hard max 100. |

**Return shape** (from handler, `srv/search-service.js:273`):

```jsonc
[
  {
    "slug":    "string (lowercased)",
    "title":   "string",
    "snippet": "string (first 240 chars of description)",
    "tags":    ["string"]            // [primaryTag] or [] when null
  }
]
```

**Example.**

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "search_tutorials",
    "arguments": { "query": "CAP HANA", "experience": "beginner", "limit": 5 }
  }
}
```

---

### 2. `list_missions`

**Purpose.** List published missions with the number of tutorials in each — the same missions the `/missions/` page shows.

**Endpoint.** `/mcp/search`

| Argument | Type            | Required | Notes |
| ---      | ---             | ---      | --- |
| `tags`   | `array<String>` | no       | Returns only missions whose `primaryTag` matches any supplied value. |
| `limit`  | `Integer`       | no       | Default 20, hard max 50. |

**Return shape** (from handler, `srv/search-service.js:327`):

```jsonc
[
  {
    "slug":          "string (lowercased)",
    "title":         "string",
    "description":   "string",
    "tutorialCount": 0
  }
]
```

**Example.**

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "list_missions",
    "arguments": { "limit": 20 }
  }
}
```

---

### 3. `get_mission`

**Purpose.** Fetch a mission by slug with its ordered tutorial list. Returns `null` for unknown/unpublished missions; slug is case-insensitive.

**Endpoint.** `/mcp/search`

| Argument | Type     | Required | Notes |
| ---      | ---      | ---      | --- |
| `slug`   | `String` | yes      | Mission slug (lowercased server-side). |

**Return shape** (from handler, `srv/search-service.js:395`):

```jsonc
{
  "slug":        "string",
  "title":       "string",
  "description": "string",
  "tutorials":   [
    { "slug": "string", "title": "string", "order": 0 }
  ]
}
```

Returns `null` when no published mission matches the slug.

**Example.**

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": {
    "name": "get_mission",
    "arguments": { "slug": "cap-fiori-app" }
  }
}
```

---

### 4. `get_tutorial`

**Purpose.** Fetch tutorial metadata and ordered step list by slug. Returns `null` for unknown slugs, empty slugs, or INACTIVE tutorials.

**Endpoint.** `/mcp/search`

| Argument | Type     | Required | Notes |
| ---      | ---      | ---      | --- |
| `slug`   | `String` | yes      | Tutorial slug (case-insensitive; lowercased server-side). |

**Return shape** (from handler, `srv/search-service.js:428`):

```jsonc
{
  "slug":        "string",
  "title":       "string",
  "description": "string",
  "tags":        ["string"],       // [primaryTag] or [] when null
  "steps":       [
    { "number": 0, "title": "string" }
  ]
}
```

Note the handler maps the DB column `stepOrder` onto the returned `number` field, matching the CDS return type.

**Example.**

```json
{
  "jsonrpc": "2.0",
  "id": 4,
  "method": "tools/call",
  "params": {
    "name": "get_tutorial",
    "arguments": { "slug": "hana-cloud-mission-1-onboarding" }
  }
}
```

---

### 5. `get_recent_news`

**Purpose.** Recent SAP developer news items — the same feed the homepage news band shows.

**Endpoint.** `/mcp/homepage`

| Argument | Type      | Required | Notes |
| ---      | ---       | ---      | --- |
| `limit`  | `Integer` | no       | Default 10, hard max 50. |

**Return shape.** `array of RssItem` (declared in `srv/homepage-service.cds:75`, populated by `fetchRssItems` in the handler at `srv/homepage-service.js:829`):

```jsonc
[
  {
    "title":       "string",
    "link":        "string",
    "publishedAt": "2026-07-08T09:44:00.000Z",
    "description": "string"
  }
]
```

The MCP tool bypasses the homepage news band's hardcoded `limit:2` and calls `fetchRssItems(SAP_NEWS_RSS_URL, { limit })` directly, so callers can request up to 50.

**Example.**

```json
{
  "jsonrpc": "2.0",
  "id": 5,
  "method": "tools/call",
  "params": {
    "name": "get_recent_news",
    "arguments": { "limit": 10 }
  }
}
```

---

### 6. `get_recent_videos`

**Purpose.** Recent SAP developer videos from the persistent `Videos` corpus, ordered by publish date descending. Corpus is refreshed twice-weekly by `srv/jobs/fetch-videos-job.js`.

**Endpoint.** `/mcp/homepage`

| Argument | Type      | Required | Notes |
| ---      | ---       | ---      | --- |
| `limit`  | `Integer` | no       | Default 10, hard max 50. |

**Return shape.** `array of VideoItem` (declared in `srv/homepage-service.cds:73`; handler at `srv/homepage-service.js:850`):

```jsonc
[
  {
    "videoId":     "string (YouTube video id)",
    "title":       "string",
    "thumbnail":   "string (URL)",
    "publishedAt": "2026-07-08T09:44:00.000Z"
  }
]
```

Returns `[]` on any DB failure — callers never see a 500.

**Example.**

```json
{
  "jsonrpc": "2.0",
  "id": 6,
  "method": "tools/call",
  "params": {
    "name": "get_recent_videos",
    "arguments": { "limit": 10 }
  }
}
```

---

### 7. `kg_prerequisites`

**Purpose.** Tutorials that teach concepts this tutorial depends on. Answers "what should I learn first?". Backed by the same knowledge graph the tutorial sidebar uses.

**Endpoint.** `/mcp/graph`

| Argument        | Type      | Required | Notes |
| ---             | ---       | ---      | --- |
| `tutorial_slug` | `String`  | yes      | Tutorial slug (lowercased server-side). |
| `depth`         | `Integer` | no       | Default 10, hard max 50. Slices the `prerequisitesOf` arm. |

**Return shape.** `array of TutorialRef` (declared in `srv/knowledge-graph-service.cds:110`):

```jsonc
[
  {
    "slug":   "string",
    "title":  "string",
    "weight": 0.00,          // Decimal(3,2), 0.00–1.00
    "reason": "string"
  }
]
```

Handler at `srv/knowledge-graph-service.js:1357` re-uses the internal `neighborhood()` handler and returns `nb.prerequisitesOf.slice(0, depth)`. On lookup failure the handler emits a JSON-RPC error with `code: 'KG_LOOKUP_FAILED'` and returns `[]`.

**Example.**

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "method": "tools/call",
  "params": {
    "name": "kg_prerequisites",
    "arguments": { "tutorial_slug": "hana-cloud-mission-3-modelling", "depth": 5 }
  }
}
```

---

### 8. `kg_what_to_learn_next`

**Purpose.** Tutorials that build on what this one teaches. Answers "what should I learn next?". PageRank-blended when `KG_PAGERANK_ENABLED=true` (#916).

**Endpoint.** `/mcp/graph`

| Argument        | Type      | Required | Notes |
| ---             | ---       | ---      | --- |
| `tutorial_slug` | `String`  | yes      | Tutorial slug (lowercased server-side). |
| `limit`         | `Integer` | no       | Default 10, hard max 50. Slices the `whatToLearnNext` arm. |

**Return shape.** `array of TutorialRef` — same shape as `kg_prerequisites` above.

Handler at `srv/knowledge-graph-service.js:1376` also re-uses `neighborhood()` and slices the `whatToLearnNext` arm. Same error posture as `kg_prerequisites`.

**Example.**

```json
{
  "jsonrpc": "2.0",
  "id": 8,
  "method": "tools/call",
  "params": {
    "name": "kg_what_to_learn_next",
    "arguments": { "tutorial_slug": "hana-cloud-mission-3-modelling", "limit": 10 }
  }
}
```

---

## Tier 2 curated tools

Additional anonymous tools extend the public MCP surface with the community-events catalog, TechEd sessions, the external-channels catalog, semantic search, SAP naming lookup, learning paths, and full news-article bodies. All are `@requires: 'any'`. `search_events`, `search_channels` and `get_news_detail` are documented below; the newer tools are summarised in [Later anonymous tools](#later-anonymous-tools).

### `search_events`

**Purpose.** Search the public SAP community events catalog — CodeJams, Devtoberfest, TechEd, and user-group events. The same events shown on the homepage events band, but fully searchable and filterable. Ordered by start date (soonest first).

**Endpoint.** `/mcp/search`

| Argument       | Type      | Required | Notes |
| ---            | ---       | ---      | --- |
| `query`        | `String`  | no       | Case-insensitive substring match on event `title` and `description`. |
| `eventType`    | `String`  | no       | One of `'codejam'`, `'teched'`, `'devtoberfest'`, `'usergroup'`. Unknown values are ignored (no filter). |
| `region`       | `String`  | no       | `'AMERICAS'`, `'EMEA'`, `'APJ'`, `'VIRTUAL'`, or `'ALL'` (default). `'VIRTUAL'` matches `virtualOrInPerson='virtual'`. |
| `upcomingOnly` | `Boolean` | no       | Default `true` — only events not yet ended (in-progress multi-day events are kept). `false` includes past events. |
| `limit`        | `Integer` | no       | Default 20, hard max 50. |

**Return shape** (handler `srv/lib/mcp-events-search.js`, backed by `CommunityEvents` in `db/external-content.cds`):

```jsonc
[
  {
    "slug":        "string",
    "title":       "string",
    "eventType":   "string",
    "description": "string",
    "location":    "string",
    "region":      "AMERICAS | EMEA | APJ | UNKNOWN",
    "isVirtual":   false,
    "startDate":   "2026-10-01",
    "endDate":     "2026-10-02",
    "url":         "string"
  }
]
```

Fails open — returns `[]` on any DB error, never a 500.

**Example.**

```json
{
  "jsonrpc": "2.0",
  "id": 9,
  "method": "tools/call",
  "params": {
    "name": "search_events",
    "arguments": { "query": "CAP", "eventType": "codejam", "region": "EMEA", "limit": 10 }
  }
}
```

---

### `search_channels`

**Purpose.** Search the public external-channels catalog — SAP and community YouTube channels, blogs, podcasts, and feeds. The same published channels shown on the `/channels` directory, fully searchable and filterable. Only published channels with a working link are returned, ordered by category then name.

**Endpoint.** `/mcp/search`

| Argument     | Type      | Required | Notes |
| ---          | ---       | ---      | --- |
| `query`      | `String`  | no       | Case-insensitive substring match across channel `name`, `purpose`, and `tags`. |
| `category`   | `String`  | no       | Exact-match filter on `category`. |
| `platform`   | `String`  | no       | Exact-match filter on `platform` (e.g. `'YouTube'`, `'Blog'`, `'Podcast'`). |
| `ownerScope` | `String`  | no       | `'sap'` (only `isSapOwned=true`), `'community'` (only non-SAP), or `'all'` (default). Unknown values are treated as `'all'`. |
| `limit`      | `Integer` | no       | Default 20, hard max 50. |

**Return shape** (handler `srv/lib/mcp-channels-search.js`, backed by `Channels` in `db/channels.cds`):

```jsonc
[
  {
    "name":        "string",
    "url":         "string",
    "purpose":     "string",
    "category":    "string",
    "subcategory": "string",
    "platform":    "string",
    "isSapOwned":  false,
    "ownerType":   "string",
    "ownerName":   "string",
    "status":      "Active | Archived | Closed | Discontinued | EOL",
    "focusAreas":  ["string"],
    "tags":        ["string"],
    "slug":        "string"
  }
]
```

Mirrors the public `/build/channels` projection: filters to `isPublished=true`, then excludes any channel whose effective `linkStatus` is `'BROKEN'` (`linkStatusOverride` wins). Internal/curation columns (`sourceId`, `notes`, `aliases`, `contentHash`, audit) are never surfaced. Fails open — returns `[]` on any DB error, never a 500.

**Example.**

```json
{
  "jsonrpc": "2.0",
  "id": 10,
  "method": "tools/call",
  "params": {
    "name": "search_channels",
    "arguments": { "query": "CAP", "platform": "YouTube", "ownerScope": "sap", "limit": 10 }
  }
}
```

---

### `get_news_detail`

**Purpose.** Fetch the full article body of one SAP Developer News item by URL. Complements `get_recent_news` (which returns only title/link/summary): pass a news item's `link` and this server-fetches the article, strips it to readable text, and returns it with metadata.

**Endpoint.** `/mcp/homepage`

| Argument | Type     | Required | Notes |
| ---      | ---      | ---      | --- |
| `url`    | `String` | yes      | The article `link` from `get_recent_news`. **Must** be an SAP news host (`news.sap.com`, `community.sap.com`, `blogs.sap.com`) or subdomain — other hosts are rejected with a JSON-RPC error (SSRF guard). |

**Return shape** (handler `srv/lib/mcp-news-detail.js`):

```jsonc
{
  "title":       "string",
  "url":         "string",
  "publishedAt": "2026-08-01T09:00:00Z",   // from article:published_time meta, may be null
  "summary":     "string",                  // og:description / meta description
  "content":     "string (readable body text, capped at 20k chars)",
  "fetchedAt":   "2026-08-22T10:00:00.000Z"
}
```

Server-fetches with an 8s timeout and a 1-hour read-through cache keyed by URL. A disallowed host returns a `400`-class error; an upstream failure returns `502`.

**Example.**

```json
{
  "jsonrpc": "2.0",
  "id": 10,
  "method": "tools/call",
  "params": {
    "name": "get_news_detail",
    "arguments": { "url": "https://news.sap.com/2026/08/some-episode/" }
  }
}
```

---

### Later anonymous tools

Declared in `srv/search-service-mcp.cds` and `srv/knowledge-graph-service-mcp.cds`; the CDS doc-comments are the authoritative argument descriptions (they become the MCP tool descriptions).

| Tool | Endpoint | Args | Notes |
|---|---|---|---|
| `search_teched` | `/mcp/search` | `query?`, `venue?` (`BERLIN`\|`VIRTUAL`), `track?`, `limit?` (max 50) | TechEd 2026 session catalog (see [TechEd Sessions](teched.md)), soonest first |
| `semantic_search` | `/mcp/search` | `query`, `corpus?` (`tutorials` default \| `concepts` \| `external` \| `teched` \| `all`), `topK?`, `minScore?` | Text-only: the server embeds the query and returns scored references (`slug`, `title`, `stepNumber`, `snippet`, `score`, `url`, `contentType`); never raw vectors, never accepts a caller vector. Returns 503 unless `ChatSettings.semanticSearchEnabled`; fails open (`[]`) on retrieval errors |
| `lookup_sap_term` | `/mcp/search` | `query`, `limit?` (max 50, default 10) | SAP Naming Center lookup (#3384): canonical name, approved abbreviation, public definition, and `formerlyKnownAs` history, resolving outdated names (e.g. "SAP CPI"). Returns only public-safe fields — never author-only brand guidance. The same catalog drives `/build/glossary`, Joule RAG, and the author naming actions on `AuthorService` |
| `analyze_and_ground_sap_prompt` | `/mcp/search` | `prompt`, `targetRuntime?`, `domains?`, `pillars?`, `guardrails?`, `jouleSolutionType?` | Anonymous 0-LLM SAP prompt grounding & deterministic blueprint (#3477): public-safe SAP Naming Center fixes (zero excluded columns), KG concepts & prerequisites, verified `developers.sap.com` tutorial citations, structured Markdown/XML, optional Joule Studio dual bundle, `{{VARIABLE}}` list, and 0–100 quality score (30 req/min/IP; gated by `PROMPT_OPTIMIZER_ENABLED`) |
| `kg_learning_path` | `/mcp/graph` | `goal`, `goal_type` (`tutorial`\|`mission`\|`group`\|`next-best`) | Ordered prerequisite chain toward a goal; `personalized` is true when the caller's completions were used |

---

## Auto tools (all services)

Every MCP-enabled service also exposes:

- **`describe`** — no arguments; returns the CSN slice for this service (entities + actions + functions + types).
- **`query`** — arguments `entity` (required), `select?`, `where?`, `top?`, `skip?`; runs a CQN `SELECT` against a queryable entity in scope. Shapes are documented at <https://cap.cloud.sap/docs/guides/protocols/mcp>.

Because `cds.mcp.per_action_tool: true` is set on this project, every action and function in each MCP-enabled service is also a first-class tool — not just the curated names listed above. For example, `SearchService.getFacets` is reachable as an MCP tool at `/mcp/search`, and `KnowledgeGraphService.neighborhood` at `/mcp/graph`. Curated tools are the ones with LLM-friendly signatures, snake_case names, and doc-comments intended for tool descriptions; the rest are available but were not shaped for MCP-first consumption. Admin actions on `KnowledgeGraphService` (`runSparql`, `mergeConcepts`, `vetoConcept`, `triggerGraphRebuild`, `publishAllConcepts`) remain gated by `@requires: 'KnowledgeGraph.Admin'` when invoked via MCP.

---

## Testing this locally

Start the CAP backend:

```bash
cds watch
```

Then hit the MCP endpoint with `tools/call`. Example — `search_tutorials`:

```bash
curl -X POST "http://localhost:4004/mcp/search" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "search_tutorials",
      "arguments": { "query": "CAP HANA", "limit": 3 }
    }
  }'
```

Example — `describe` (introspect the service):

```bash
curl -X POST "http://localhost:4004/mcp/search" \
  -H "Content-Type: application/json" \
  -d '{ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "describe", "arguments": {} } }'
```

Example — `query` over `SearchableItems`:

```bash
curl -X POST "http://localhost:4004/mcp/search" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": 3,
    "method": "tools/call",
    "params": {
      "name":      "query",
      "arguments": { "entity": "SearchService.SearchableItems", "top": 3 }
    }
  }'
```

Success responses come back wrapped in the standard `result.content[0].text` envelope with the handler's return value JSON-stringified. Failure responses use the standard JSON-RPC `error` object.

---

## Phase 2: Authenticated tools

Phase 2 adds nine authenticated tools across two services: seven on `DeveloperService` (user progress + step content) and two on `HomepageService` (personalized recommendations). All nine require a valid XSUAA JWT or a PAT with at least `read` scope.

### Route decision matrix

| Client type | Route | Auth mechanism |
| --- | --- | --- |
| Browser agent (Claude Desktop OAuth) | `/mcp-auth/api` | OAuth 2.1 + PKCE via XSUAA/IAS |
| Headless agent (Claude Code, CI, VS Code extension) | `/mcp-pat/api` | Bearer PAT (`pat_...`) |
| Anonymous / public content | `/mcp/*` | none |

`/mcp-auth/*` carries the full XSUAA bearer from the approuter. `/mcp-pat/*` is handled by `srv/lib/mcp-pat-middleware.js` before the CAP runtime sees the request — the middleware resolves the PAT to a synthetic `req.user` and attaches `tokenSource: 'pat'`. Both paths converge on `resolveDbUser()` and the same CAP handlers.

### 9. `get_my_tutorials`

**Purpose.** The authenticated user's tutorials filtered by progress status.

**Endpoint.** `/mcp-auth/api` or `/mcp-pat/api`  **Auth.** `@requires: 'authenticated-user'`

| Argument | Type | Required | Notes |
| --- | --- | --- | --- |
| `status` | `String` | no | `'in_progress'`, `'completed'`, `'all'` (default). |
| `limit` | `Integer` | no | Default 20, max 50. |

**Return shape.** `array of TutorialProgress` — slug, title, progress fields. See `srv/developer-service.cds`.

---

### 10. `get_my_missions`

**Purpose.** The authenticated user's missions filtered by status.

**Endpoint.** `/mcp-auth/api` or `/mcp-pat/api`  **Auth.** `@requires: 'authenticated-user'`

| Argument | Type | Required | Notes |
| --- | --- | --- | --- |
| `status` | `String` | no | `'in_progress'`, `'completed'`, `'not_started'`, `'all'` (default). |
| `limit` | `Integer` | no | Default 10, max 50. |

---

### 11. `get_my_events`

**Purpose.** The authenticated user's registered events.

**Endpoint.** `/mcp-auth/api` or `/mcp-pat/api`  **Auth.** `@requires: 'authenticated-user'`

| Argument | Type | Required | Notes |
| --- | --- | --- | --- |
| `when` | `String` | no | `'upcoming'` (default), `'past'`, `'registered'`. |
| `limit` | `Integer` | no | Default 20, max 50. |

---

### 12. `get_my_completed_steps`

**Purpose.** Step numbers the user has completed for a specific tutorial.

**Endpoint.** `/mcp-auth/api` or `/mcp-pat/api`  **Auth.** `@requires: 'authenticated-user'`

| Argument | Type | Required | Notes |
| --- | --- | --- | --- |
| `slug` | `String` | yes | Tutorial slug (lowercased server-side). |

**Return shape.** `array of Integer` — the completed step numbers. Returns 404 for unknown slugs.

---

### 13. `get_tutorial_step`

**Purpose.** One step of a tutorial, as token-efficient markdown (default) or sliced HTML. Available on both the anonymous (`/mcp/search`) and authenticated (`/mcp-auth/api`, `/mcp-pat/api`) routes — authenticated callers also emit a `tokenSource`-tagged metric.

**Endpoint.** `/mcp/search`, `/mcp-auth/api`, or `/mcp-pat/api`  **Auth.** None required (anonymous mount), or `@requires: 'authenticated-user'` (authenticated mount).

| Argument | Type | Required | Notes |
| --- | --- | --- | --- |
| `slug` | `String` | yes | Tutorial slug. |
| `stepNumber` | `Integer` | yes | 1-based step number. |
| `format` | `String` | no | `'markdown'` (default; source markdown matching `/tutorials/<slug>.md`) or `'html'` (sliced HTML). |
| `variants` | `String` | no | JSON-encoded preference map, e.g. `{"runtime":"java"}`. For `format='markdown'`, OPTION blocks tagged with a matching `sync=` key return only the preferred variant. Unknown keys are ignored. |

**Return shape.**

```jsonc
{
  "slug":          "string",
  "stepNumber":    1,
  "stepTitle":     "string",
  "content":       "string (markdown or HTML fragment, per contentFormat)",
  "contentFormat": "markdown | html",
  "textLength":    0,
  "totalSteps":    0,
  "timeMinutes":   5,      // only when the step heading declares {time=…} and format='markdown'
  "optional":      false   // only when the step heading declares {optional} and format='markdown'
}
```

Returns 404 if the tutorial or step is not in the content store. Backed by `srv/lib/tutorial-step-slicer.js`; cached via the shared `caching` service (cds-caching, #1180) keyed by `slice:<slug>::<activeManifestVersion>`. Disabled if `KG_STEP_SLICER_ENABLED=false`.

---

### 14. `complete_step`

**Purpose.** Mark a tutorial step as completed. Writes progress; requires `pat-write` pseudo-role for PAT callers.

**Endpoint.** `/mcp-auth/api` or `/mcp-pat/api`  **Auth.** `@requires: 'authenticated-user'`. PAT callers need `scopes: ['read', 'write']`.

| Argument | Type | Required | Notes |
| --- | --- | --- | --- |
| `slug` | `String` | yes | Tutorial slug. |
| `stepNumber` | `Integer` | yes | 1-based step number. |

Delegates to the existing `completeStep` action — the same audit trail fires for browser and MCP callers.

---

### 15. `reset_tutorial_progress`

**Purpose.** Reset all step progress for a tutorial. Writes progress; requires `pat-write` pseudo-role for PAT callers. Emits `TutorialProgressReset` audit event with `tokenSource` field.

**Endpoint.** `/mcp-auth/api` or `/mcp-pat/api`  **Auth.** `@requires: 'authenticated-user'`. PAT callers need `scopes: ['read', 'write']`.

| Argument | Type | Required | Notes |
| --- | --- | --- | --- |
| `slug` | `String` | yes | Tutorial slug. |

---

### 16. `get_my_recommended_tutorials`

**Purpose.** Persona-ranked tutorial recommendations from `HomepageForYouCandidates`.

**Endpoint.** `/mcp-auth/homepage` or `/mcp-pat/homepage`  **Auth.** `@requires: 'authenticated-user'`

| Argument | Type | Required | Notes |
| --- | --- | --- | --- |
| `limit` | `Integer` | no | Default 10, max 50. |

**Return shape.** `array of TutorialRef` (slug, title, snippet, tags) — ranked by persona fit. Anonymous users (no `UserLearningPreferences`) receive the un-personalized pool.

---

### 17. `get_my_recommended_missions`

**Purpose.** Persona-ranked mission recommendations from `HomepageForYouCandidates`.

**Endpoint.** `/mcp-auth/homepage` or `/mcp-pat/homepage`  **Auth.** `@requires: 'authenticated-user'`

| Argument | Type | Required | Notes |
| --- | --- | --- | --- |
| `limit` | `Integer` | no | Default 10, max 50. |

**Return shape.** `array of MissionRef` (slug, title, description, tutorialCount).

---

### 18. `get_my_owned_tutorials` (Phase 4 — Author, #3373)

> Items 18-21 are the author-scoped tools added in #3373 on `DeveloperService`. They require only `authenticated-user` at the service level; ownership is enforced inside the handler (`get_my_tutorial_feedback` returns 403 for tutorials the caller does not own). They are reachable at `/mcp-auth/api` and `/mcp-pat/api`; they are not tied to the `Tutorial.Author` XSUAA scope.

**Purpose.** Lists the tutorials authored or owned by the signed-in user (matching `MyOwnedTutorials` priority signals 1, 3, and 4), including review-freshness metadata (`daysSinceReview`, `needsReview` when >= 120 days or unreviewed) and source repository name.

**Endpoint.** `/mcp-auth/api` or `/mcp-pat/api`  **Auth.** `@requires: 'authenticated-user'`

| Argument | Type | Required | Notes |
| --- | --- | --- | --- |
| `filter` | `String` | no | `'all'` (default) or `'needs_review'`. |
| `limit` | `Integer` | no | Default 50, max 100. |

---

### 19. `get_my_tutorial_feedback` (Phase 4 — Author)

**Purpose.** Returns learner feedback ratings and comments for a tutorial owned by the signed-in author. Enforces ownership (`403` if the caller does not own the tutorial; `404` if the slug does not exist). Never exposes `submitterIpHash` or learner PII.

**Endpoint.** `/mcp-auth/api` or `/mcp-pat/api`  **Auth.** `@requires: 'authenticated-user'`

| Argument | Type | Required | Notes |
| --- | --- | --- | --- |
| `slug` | `String` | yes | Lowercase canonical tutorial slug. |
| `limit` | `Integer` | no | Default 20, max 50. |

---

### 20. `check_slug_available` (Phase 4 — Author)

**Purpose.** Case-insensitive slug availability check before creating a new tutorial.

**Endpoint.** `/mcp-auth/api` or `/mcp-pat/api`  **Auth.** `@requires: 'authenticated-user'`

| Argument | Type | Required | Notes |
| --- | --- | --- | --- |
| `slug` | `String` | yes | Candidate tutorial slug. |

**Return shape.** `{ slug: String, available: Boolean }`.

---

### 21. `search_taxonomy_tags` (Phase 4 — Author)

**Purpose.** Searches the canonical `Tags` taxonomy for valid `primary_tag` and `tags` frontmatter values.

**Endpoint.** `/mcp-auth/api` or `/mcp-pat/api`  **Auth.** `@requires: 'authenticated-user'`

| Argument | Type | Required | Notes |
| --- | --- | --- | --- |
| `query` | `String` | no | Case-insensitive substring matched against `name`, `label`, `titlePath`, and `mdFormat`. |
| `limit` | `Integer` | no | Default 20, max 50. |

**Return shape.** `array of { name, label, titlePath, mdFormat }`.

---

### 22. `get_my_memories` (Joule Memory, #3476)

**Purpose.** Returns the signed-in developer's Joule Memory profile, including platform/user settings (`featureEnabled`, `implicitCaptureAvailable`, `memoryEnabled`, `autoCaptureEnabled`), capacity (`count`, `maxMemories`), and active atomic memory items ordered deterministically by `(category, createdAt, ID)` with optional KG Concept links (`conceptSlug`, `conceptName`). Remains readable even when `ChatSettings.memoryEnabled` is turned off (`featureEnabled: false`) so developers retain access to their stored profile.

**Endpoint.** `/mcp-auth/api` or `/mcp-pat/api`  **Auth.** `@requires: 'authenticated-user'` (PAT `read` scope or OAuth/JWT). Runs locally on both `tutorials-srv` and `srv-mcp`.

| Argument | Type | Required | Notes |
| --- | --- | --- | --- |
| `category` | `String` | no | Optional filter: `tech_stack` \| `environment_tooling` \| `response_preferences` \| `learning_goals`. Invalid values reject with `400`. |

**Return shape.** `{ featureEnabled, implicitCaptureAvailable, memoryEnabled, autoCaptureEnabled, maxMemories, count, items: [{ ID, category, content, source, revision, lastConfirmedAt, createdAt, modifiedAt, conceptSlug, conceptName }] }`.

---

### 23. `manage_my_memories` (Joule Memory, #3476)

**Purpose.** Creates, updates, soft-deletes, or clears the signed-in developer's Joule Memory items (`source = 'mcp'`). Every write runs through enterprise secret/PII/prompt-injection guardrails (`packages/core/memory-guardrails.js`) and Jaccard/canonical-hash conflict deduplication (`srv/lib/memory/memory-reconciler.js`).

**Endpoint.** `/mcp-auth/api` or `/mcp-pat/api`  **Auth.** `@requires: 'authenticated-user'`; PAT callers MUST carry `write` scope (`pat-write`, else `403`). On `/mcp-auth/api` (`srv-mcp`), writes forward to `tutorials-srv` via `MainDeveloperService.manageDeveloperMemoryFor` (`@(requires: 'InternalWrite')`, matching `#1105 C1`).

**Platform kill-switch.** Returns `503` for `create`, `update`, and `delete` when `ChatSettings.memoryEnabled` is `false`. `clear_all` remains permitted even when `memoryEnabled` is `false` so developers always retain data-erasure rights.

| Argument | Type | Required | Notes |
| --- | --- | --- | --- |
| `action` | `String` | yes | One of `create` \| `update` \| `delete` \| `clear_all`. |
| `category` | `String` | create | One of `tech_stack` \| `environment_tooling` \| `response_preferences` \| `learning_goals` (required for `create`; optional for `update`). |
| `content` | `String` | create | Concise 3rd-person plain-text fact (3–240 chars; no secrets, PII, URLs, or markup tags). Required for `create`; optional for `update`. |
| `memoryId` | `UUID` | update / delete | Existing memory UUID owned by the signed-in developer (`404` if not found or owned by another user). |

**Return shape.** `{ status, action, undoable, reasonCode, userMessage, deletedCount, memory }`.

---

### 24. `optimize_sap_prompt` (Prompt Optimizer AI Synthesis, #3477)

**Purpose.** Runs the full 5-stage SAP Prompt Optimizer pipeline — secret redaction, public-safe SAP Naming Center + Tranches 1 & 2 resolution, HANA DB-native `TUTORIALS_AICORE` KG & tutorial retrieval, optional signed-in Developer Memory (`#3476`) injection, forced tool-call AI synthesis, and deterministic Stage 5 post-verification (auto-fixing any leaked deprecated term and stripping any citation slug not in the DB allowlist).

**Endpoint.** `/mcp-auth/api` or `/mcp-pat/api`  **Auth.** `@requires: 'authenticated-user'`; **both `read` and `write` PAT scopes** (as well as JWT/IAS OAuth) are allowed because zero DB rows are mutated (accepted bounded AI Core cost tradeoff, strictly capped at 30 req/hr/user via shared `kg:rl:*`). On `/mcp-auth/api` (`srv-mcp`), forwards to `tutorials-srv` via `MainDeveloperService.optimizeSapPromptFor` (`@(requires: 'InternalWrite')`) since `tutorials-srv-mcp` intentionally does not bind `tutorials-aicore`.

**Feature flag.** Returns `503` when `PROMPT_OPTIMIZER_ENABLED` (`ImsConfig` `flag.promptOptimizer.enabled`) is `false`.

| Argument | Type | Required | Notes |
| --- | --- | --- | --- |
| `prompt` | `LargeString` | yes | Rough SAP developer prompt (1–8,000 chars; secrets redacted). |
| `targetRuntime` | `String` | no | `'coding-agent'` (default) \| `'joule-studio'` \| `'architecture-qa'`. |
| `domains` | `String[]` | no | SAP domain IDs (e.g. `['finance','cx']`). Auto-detected if omitted. |
| `pillars` | `String[]` | no | SAP tech pillar IDs (e.g. `['cap-node','ui5-fe']`). Auto-detected if omitted. |
| `guardrails` | `String[]` | no | Clean Core & governance guardrails (`clean-core-tier1`, `btp-destination-pp`, `cap-security`, `multitenancy-mtx`). |
| `includeDeveloperMemory` | `Boolean` | no | When `true` and Joule Memory is enabled, injects saved stack preferences. |
| `jouleWizardJson` | `LargeString` | no | Optional JSON string of the 4-step Joule Studio Wizard specification. |

**Return shape.** `{ synthesisMode, modelName, warning, targetRuntime, optimizedPromptMarkdown, optimizedPromptXml, jouleBundle, variables, rationales, namingFixes, concepts, prerequisites, groundedFrom, qualityScore, developerMemoriesApplied }`.

---

---

## Phase 3 KG deep-dive tools (anonymous, `/mcp/graph`)

Four additional tools on `KnowledgeGraphService`, reachable at `/mcp/graph`. All anonymous; no auth required.

| Tool | Args | Returns |
|---|---|---|
| `kg_shared_concepts` | `slug_a`, `slug_b` | concept overlap `[{conceptSlug, name}]` |
| `kg_neighborhood` | `slug`, `depth?` | four arms `{prerequisites, whatToLearnNext, sharedConcepts, teaches}` |
| `kg_search_concepts` | `query`, `maxConcepts?`, `maxTutorials?` | `{concepts[], tutorials[]}` |
| `kg_community` | `id` (community fingerprint) | `{communityId, label, memberTutorials[], size, promotedToMissionSlug}` |

Notes:

- **`kg_shared_concepts`** returns `{conceptSlug, name}` pairs — there is no `score` field (always-zero in the original algorithm, removed for clarity).
- **`kg_community`** takes the community **fingerprint** (a stable `String(64)` key), not a numeric ID. Read-only; DEV-only until #917 promotion reaches PROD.

---

## Phase 3 admin tools (`/mcp-admin/*`, XSUAA-gated)

These tools are mounted under `/mcp-admin/*` by `srv/lib/mcp-compose-router.js`. They require a valid XSUAA bearer with the scopes listed below — the approuter enforces XSUAA (scope `Tutorial.MCP`) on `/mcp-admin/*`.

> **All admin tools also require the service-level `Admin` scope** (CAP ANDs it with the per-tool scope shown). A caller with `Tutorial.MCP` + `Tutorial.Author` but without `Admin` will receive a 403 from the service layer.

| Tool | Required scope | Wraps |
|---|---|---|
| `merge_concepts` | `KnowledgeGraph.Admin` | `KnowledgeGraphService.mergeConcepts` action |
| `promote_community_to_mission` | `SuperAdmin` | `AdminService.promoteCommunityToMission` action |
| `trigger_rebuild` | `Tutorial.Author` | GitHub `rebuild-content.yml` workflow dispatch (preferred path) |
| `publish_content` | `SuperAdmin` | In-process `POST /content/publish` (emergency lever; requires `CONTENT_API_KEY` configured — returns 503 otherwise) |

> `publish_content` requires **SuperAdmin** (not `Tutorial.Author`) because it is an emergency lever that bypasses the normal CI validation path. Prefer `trigger_rebuild` for routine content updates.

### Batch curation tools (#3393)

Four write tools and three read helpers on `AdminService` (`srv/admin-service-mcp.cds`) let operators and AI agents curate homepage and catalog content in bulk. They are the supported path for ongoing curation of `HomepageShelves`, `HomepageForYouCandidates`, `Missions`/`Groups`, and `Concepts`; the seed files (`homepage-shelves-defaults.js`, `seed-for-you-candidates.cjs`, `seed-sapphire-2026-concepts.js`) are cold-start fixtures only.

| Tool | Per-tool scope (in addition to service-level `Admin`) | Operations (`ops[].op`) |
|---|---|---|
| `curate_homepage_shelves` | `Admin` | `upsert`, `patch`, `deactivate`; `allowOverwriteReviewed?` |
| `curate_for_you_candidates` | `Admin` | `upsert`, `patch`, `deactivate` |
| `curate_missions_and_groups` | `Admin` or `Tutorial.Author` | `create`, `patchMetadata`, `setHierarchy`, `addItems`, `removeItems` |
| `curate_concepts` | `Admin` or `KnowledgeGraph.Admin` | `upsert`, `patch`, `publish`, `unpublish`, `retire`; `allowOverwriteReviewed?` |
| `list_homepage_shelves` / `list_for_you_candidates` / `get_mission_or_group_detail` | `Admin` (detail: `Admin` or `Tutorial.Author`) | read-only inspection before curating |

All four `curate_*` tools **default to `dryRun: true`** and return `{ dryRun, summary, diffs[] }` with field-level before/after snapshots and `humanEditedWarning` flags. Commits validate input, protect REVIEWED/APPROVED copy unless `allowOverwriteReviewed` is set, write `BtpAuditLog` entries, and trigger a catalog-only rebuild. `curate_missions_and_groups` rejects with 409 when an active Fiori Elements draft exists for the target.

The same actions are reachable three ways:

- MCP over `/mcp-admin/*` (XSUAA, `Tutorial.MCP` + `Admin`).
- MCP over `/mcp-pat/admin` with an admin-scoped PAT (the PAT tier rewrites to the `/mcp/admin` mount; the `admin` scope is offered at `/me/tokens/` only to holders of the Tutorials Admin role, and only when `PAT_ADMIN_SCOPE_ENABLED` is on).
- CLI: `npm run admin:curate -- --env <dev|prod|local> --file changes.json` (dry run) and `... --commit` to apply. The spec file is JSON or YAML keyed by action (`homepageShelves`, `forYouCandidates`, `missionsAndGroups`, `concepts`, or the full `curate_*` names); see `scripts/admin-curate.cjs`.

---

## Phase 3 resources

Three resource URI schemes are served by the compose router. The compose router is mounted at `/mcp/graph` (KnowledgeGraphService) and `/mcp/admin` (AdminService). These mounts are also reachable on the authenticated surfaces: the approuter rewrites `/mcp-auth/*` → srv `/mcp/*` and `/mcp-pat/*` → srv `/mcp/*`, so resources are accessible at all three surfaces. There is no `/mcp-auth/api` resources endpoint.

| URI scheme | What it returns |
|---|---|
| `tutorial://<slug>` | Tutorial metadata, step titles, and rendered HTML |
| `mission://<slug>` | Mission and its ordered tutorial list |
| `concept://<id>` | Knowledge-graph concept and the tutorials that teach it |

Discover available resources with `resources/list`; fetch one with `resources/read <uri>`.

---

## Phase 3 prompts

Four reusable prompt templates, discoverable via `prompts/list` on any Phase-3-enabled endpoint:

| Prompt | Arguments | What it does |
|---|---|---|
| `summarize_mission_for_beginner` | `mission_slug` | Beginner-friendly mission summary |
| `generate_lab_exercise` | `tutorial_slug`, `step?` | Hands-on lab from a tutorial step |
| `explain_concept` | `concept_id` | Explains a KG concept and its tutorials |
| `suggest_learning_path` | `from_slug`, `to_slug` | Ordered path between two tutorials |
| `optimize_sap_prompt` | `prompt`, `target_runtime?`, `clean_core?` | Grounds & optimizes an SAP prompt via `analyze_and_ground_sap_prompt`, `lookup_sap_term`, and `kg_prerequisites` (#3477) |

Invoke with `prompts/get`; the client fills in the arguments.

---

## Related

- End-user quickstart (Claude Desktop / Claude Code wiring): [docs/end-users/mcp-quickstart.md](../../end-users/mcp-quickstart.md)
- Operator runbook (enable/disable, kill switch, smoke tests): [docs/developers/operations/mcp-server.md](../operations/mcp-server.md)
- HCQL protocol adapter (sibling protocol, same URL pattern): [hcql-support.md](./hcql-support.md)
- Issue: [sap-tutorials/tutorials-ims#912](https://github.com/sap-tutorials/tutorials-ims/issues/912)
- Upstream: [CAP MCP protocol adapter](https://cap.cloud.sap/docs/guides/protocols/mcp)
