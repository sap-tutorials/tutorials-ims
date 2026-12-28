---
name: sap-developers-mcp
description: Use when connecting an MCP client (Claude Code, Claude Desktop, Joule Work Desktop, Joule Studio, Cursor, OpenCode, or any MCP-compatible agent) to the SAP Developers hosted MCP server to search tutorials, read step markdown/HTML, query missions and the knowledge graph, search community events/channels/TechEd sessions, or access personalized tutorial progress. Covers anonymous read-only endpoints plus authenticated access via Personal Access Token (PAT) and OAuth 2.1 (native RFC 7591 Dynamic Client Registration + IAS mcp-remote fallback).
---

# SAP Developers hosted MCP server

The SAP Developers site ([developers.sap.com](https://developers.sap.com)) exposes a hosted
**Model Context Protocol** server so any MCP client can search tutorials, read tutorial steps in
Markdown or HTML, inspect missions, query the knowledge graph, search events/channels/TechEd
sessions, and (when signed in) read or update personal tutorial progress — no scraping, no SDK.

The server speaks **Streamable HTTP** (MCP protocol `2025-06`). It is built on `@cap-js/mcp` over
the platform's CAP backend, and each service is mounted at its own path — **there is no aggregate
`/mcp` root**.

## Base URLs

- **Production:** `https://developers.sap.com`
- **Dev:** ask your admin for the current dev route

Replace `<base>` below with the right host.

## Four access tiers

| Namespace | Auth | Use for |
| --- | --- | --- |
| `/mcp/*` | none (anonymous, read-only / stateless sandbox) | search, step content, missions, news/videos, events/channels/TechEd, knowledge graph, ABAP Cloud Playground |
| `/mcp-pat/*` | Personal Access Token (`Bearer pat_...`) | headless/CI + personal progress — **simplest** |
| `/mcp-auth/*` | OAuth 2.1 + PKCE (SAP IAS, supports RFC 7591 DCR) | interactive personal progress in desktop/CLI clients |
| `/mcp-admin/*` | XSUAA/IAS (`Admin` + per-tool scope) | admin/author curation (`trigger_rebuild`, `merge_concepts`, etc.) |

Pick anonymous unless you need *your* tutorial progress, personalized recommendations, or author/admin actions.

## Anonymous (read-only) — start here

Four services, each mounted separately:

| Service | Endpoint | Curated Tools |
| --- | --- | --- |
| Search | `<base>/mcp/search` | `search_tutorials`, `get_tutorial`, `get_tutorial_step`, `list_missions`, `get_mission`, `search_events`, `search_channels`, `search_teched`, `semantic_search`, `lookup_sap_term` |
| Homepage | `<base>/mcp/homepage` | `get_recent_news`, `get_recent_videos`, `get_news_detail` |
| Knowledge graph | `<base>/mcp/graph` | `kg_prerequisites`, `kg_what_to_learn_next`, `kg_neighborhood`, `kg_shared_concepts`, `kg_search_concepts`, `kg_community`, `learningPath`, `searchKG` |
| ABAP Cloud Playground | `<base>/mcp/abap` | `SAPSE.adt-vscode`-compatible tools (`abap_destination_list`, `abap_repository_search_object`, `abap_object_create`, `abap_object_check`, `abap_object_activate`, `abap_unit_run_tests`, `abap_atc_*`, `abap_object_get_document_symbols`, `abap_object_run_action`) + `abap_playground_run`, `abap_playground_preview_entity`, `abap_playground_debug_trace`, `abap_playground_expand_to_class`, `abap_playground_compile_cds_sql` (plus `abap://dmo/schemas` resource) |

Each service also auto-exposes `describe` (returns the service CSN) and a generic CQN `query` tool.

### Key anonymous tool tips for agents

- **`get_tutorial_step(slug, stepNumber, format?, variants?)`** — Available anonymously on `/mcp/search` (and authenticated on `/mcp-pat/api` / `/mcp-auth/api`). Defaults to `format='markdown'` (token-efficient source Markdown matching `/tutorials/<slug>.md`, plus `timeMinutes` and `optional` step-pacing metadata when declared) or `format='html'`. Pass `variants` as a JSON string (e.g. `'{"runtime":"java"}'`) to filter `sync=` option blocks to only the preferred variant.
- **`semantic_search(query, corpus?, topK?, minScore?)`** — Vector search over `'tutorials'` (default), `'concepts'`, `'external'`, `'teched'`, or `'all'`. The server embeds the text query server-side.
- **`lookup_sap_term(query, limit?)`** — Query the SAP Naming Center catalog (supports bidirectional old↔new product name lookup) to verify canonical SAP product/service names, approved abbreviations, definitions, and `formerlyKnownAs` mappings.
- **`search_events` / `search_channels` / `search_teched`** — Search upcoming SAP community events (CodeJams, Devtoberfest, TechEd, user groups), curated SAP/community channels (YouTube, blogs, podcasts), and SAP TechEd 2026 sessions (`BERLIN` or `VIRTUAL`).
- **`abap-cloud` CLI companion (`/mcp/abap`)** — For offline/CI Clean Core linting (`abap-cloud check ./src --format sarif` / `--fix`), formatting (`fmt --check`), local ABAP Unit testing (`test --format junit`), or running the local stdio/HTTP MCP server from one binary (`abap-cloud mcp --stdio`), see the prebuilt binaries at [`sap-tutorials/abap-cloud-rs` releases](https://github.com/sap-tutorials/abap-cloud-rs/releases/tag/abap-cloud-cli/v0.1.0). Pass `--remote` to hit `https://developers.sap.com/mcp/abap` from the CLI.

**Add to Claude Code:**

```bash
claude mcp add --transport http sap-developers-search https://developers.sap.com/mcp/search
claude mcp add --transport http sap-developers-graph  https://developers.sap.com/mcp/graph
claude mcp add --transport http sap-developers-abap   https://developers.sap.com/mcp/abap
```

**Claude Desktop / Cursor / OpenCode / any MCP client** (`.mcp.json` or client config):

```json
{
  "mcpServers": {
    "sap-developers-search":   { "type": "http", "url": "https://developers.sap.com/mcp/search" },
    "sap-developers-homepage": { "type": "http", "url": "https://developers.sap.com/mcp/homepage" },
    "sap-developers-graph":    { "type": "http", "url": "https://developers.sap.com/mcp/graph" },
    "sap-developers-abap":     { "type": "http", "url": "https://developers.sap.com/mcp/abap" }
  }
}
```

**Reachability check** (expect a JSON or SSE `text/event-stream` reply):

```bash
curl -sS -X POST https://developers.sap.com/mcp/search \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Authenticated — personal progress & recommendations

Authenticated tools span two services (**DeveloperService** at `/mcp-pat/api` or `/mcp-auth/api`, and **HomepageService** at `/mcp-pat/homepage` or `/mcp-auth/homepage`):

| Tool | Mount suffix | What it does |
| --- | --- | --- |
| `get_my_tutorials` | `/api` | your in-progress and completed tutorials (`in_progress` \| `completed` \| `all`) |
| `get_my_missions` | `/api` | your mission progress (`in_progress` \| `completed` \| `not_started` \| `all`) |
| `get_my_events` | `/api` | your registered/upcoming/past events |
| `get_my_completed_steps` | `/api` | completed step numbers + attempt number for one tutorial |
| `get_tutorial_step` | `/api` (or `/mcp/search`) | single tutorial step in `markdown` (default, with `variants` filter) or `html` |
| `complete_step` | `/api` | mark a step done (PAT callers need `write` scope) |
| `reset_tutorial_progress` | `/api` | reset all progress on a tutorial and start a new attempt (needs `write` scope) |
| `get_my_owned_tutorials` | `/api` | tutorials authored/owned by you, with `daysSinceReview`, `needsReview` (>=120d), and `repositoryName` (`filter`: `'all'` \| `'needs_review'`) |
| `get_my_tutorial_feedback` | `/api` | learner ratings & comments for a tutorial you own (`403` if not owner) |
| `check_slug_available` | `/api` | case-insensitive slug availability check before creating a new tutorial |
| `search_taxonomy_tags` | `/api` | search canonical SAP Tutorials taxonomy tags (`name`, `label`, `titlePath`, `mdFormat`) |
| `get_my_recommended_tutorials` | `/homepage` | persona-ranked tutorial recommendations |
| `get_my_recommended_missions` | `/homepage` | persona-ranked mission recommendations |

### Option A — Personal Access Token (recommended for CLI, CI & headless agents)

Simplest path — no browser redirect or OAuth handshake required.

1. Sign in to `<base>/me/tokens/` (requires the **Tutorials MCP Users** role collection).
2. **Create token** → name it, pick scopes (`read`, or `read write` to allow `complete_step` /
   `reset_tutorial_progress`), set a TTL. The token (`pat_...`) is shown **once** — copy it
   immediately (the server stores only a SHA-256 hash).
3. Point your client at `/mcp-pat/api` (and `/mcp-pat/homepage` for recommendations) with a bearer header:

```json
{
  "mcpServers": {
    "sap-developers-auth": {
      "type": "http",
      "url": "https://developers.sap.com/mcp-pat/api",
      "headers": { "Authorization": "Bearer pat_..." }
    }
  }
}
```

An expired or revoked PAT returns `401`.

### Option B — Native HTTP OAuth (Claude Code, Claude Desktop, Joule Work Desktop)

The server implements **RFC 7591 Dynamic Client Registration (DCR)** as a facade over the
environment's SAP IAS public OIDC client. Clients with built-in HTTP OAuth discover the
`registration_endpoint` from `<base>/.well-known/oauth-authorization-server`, self-register
automatically, and need **no `client_id` configuration**:

```json
{
  "mcpServers": {
    "sap-developers-auth": {
      "type": "http",
      "url": "https://developers.sap.com/mcp-auth/api"
    }
  }
}
```

Approve the SAP Universal ID sign-in in the browser on first connect; tokens are cached and refreshed automatically.

### Option C — OAuth via `mcp-remote` (older clients without native HTTP OAuth)

For clients that do not support native HTTP OAuth + DCR, bridge through `mcp-remote` and supply
the environment's **SAP IAS public OIDC `client_id`** (`tutorials-identity` app, PKCE S256, no secret):

```bash
npm install -g mcp-remote
```

```json
{
  "mcpServers": {
    "sap-developers-auth": {
      "command": "npx",
      "args": [
        "-y", "mcp-remote", "https://developers.sap.com/mcp-auth/api",
        "--static-oauth-client-info", "{\"client_id\":\"5a7cb5fd-a0f0-4678-8f51-f8c471e0ab34\"}",
        "--host", "localhost"
      ]
    }
  }
}
```

**The `client_id` is environment-specific (SAP IAS tenant `atxgsg7zi`):**

| Environment | `<base>` | IAS `client_id` |
| --- | --- | --- |
| Production | `https://developers.sap.com` | `5a7cb5fd-a0f0-4678-8f51-f8c471e0ab34` |
| Dev | your dev route | `0b1e8b56-5f5d-4ebf-a9e9-28aae2964236` |

> **Retired XSUAA IDs:** The old `sb-tutorials-prod!t676072` / `sb-tutorials!t676072` XSUAA client IDs are **retired** (#2593) and rejected at the IAS authorize endpoint. To confirm the current ID for an environment, inspect `VCAP_SERVICES.identity[].credentials.clientid` on that environment's `tutorials-srv-mcp` app.

## Author & Admin tools (`/mcp-admin/*`)

Mounted at `<base>/mcp-admin` (requires `Admin` + the tool's specific scope):

| Tool | Required scope | What it does |
| --- | --- | --- |
| `trigger_rebuild` | `Tutorial.Author` (+ `Admin`) | Dispatches `rebuild-content.yml` on GitHub (`slug` for ~2 min single-tutorial rebuild, or `mode='full'` / `'catalog-only'`) |
| `curate_homepage_shelves` | `Admin` | Batch-curate homepage shelves & shelf entries (`dryRun` by default; commits with audit + catalog rebuild) |
| `curate_for_you_candidates` | `Admin` | Batch-curate persona For-You recommendation candidates (`dryRun` by default) |
| `curate_missions_and_groups` | `Admin` *(action allows `Admin` or `Tutorial.Author`; `AdminService` requires `Admin`)* | Batch-curate Missions, Groups, and ordered tutorial assignments (`dryRun` by default) |
| `curate_concepts` | `Admin` *(action allows `Admin` or `KnowledgeGraph.Admin`; `AdminService` requires `Admin`)* | Batch-curate Knowledge Graph Concepts (`dryRun` by default) |
| `merge_concepts` | `KnowledgeGraph.Admin` (+ `Admin`) | Merges a duplicate knowledge-graph concept into a canonical one |
| `promote_community_to_mission` | `SuperAdmin` (+ `Admin`) | Drafts a mission from a Louvain-detected knowledge-graph community |
| `publish_content` | `SuperAdmin` (+ `Admin`) | Emergency direct HTML publish (prefer `trigger_rebuild`) |

## Resources & prompts

The server also exposes MCP **resources** (`resources/list`, `resources/read` on `/mcp/graph` and `/mcp/admin`):

- `tutorial://<slug>` — a tutorial's metadata, step titles, and rendered HTML
- `mission://<slug>` — a mission and its ordered tutorials
- `concept://<id>` — a knowledge-graph concept and the tutorials that teach it

…and reusable **prompt templates** (`prompts/list`, `prompts/get`):

| Prompt | Arguments |
| --- | --- |
| `summarize_mission_for_beginner` | `mission_slug` |
| `generate_lab_exercise` | `tutorial_slug`, `step?` |
| `explain_concept` | `concept_id` |
| `suggest_learning_path` | `from_slug`, `to_slug` |

## Older stdio-only clients

Clients that only speak stdio bridge through `mcp-remote`:

```json
{
  "mcpServers": {
    "sap-developers-search": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://developers.sap.com/mcp/search"]
    }
  }
}
```

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `initialize` returns `401` | You hit `/mcp-auth/*` or `/mcp-pat/*` anonymously. Use `/mcp/*` for anonymous access. |
| `tools/list` is empty | Wrong path. Each service mounts separately — `/mcp/search`, `/mcp/homepage`, `/mcp/graph`, `/mcp/abap`. No aggregate `/mcp` root. |
| `WrongAudience` / `invalid_token` `401` after browser login | Used the Dev IAS `client_id` against Prod (or vice versa) with `mcp-remote`, or used a retired `sb-tutorials*` XSUAA ID. Match the IAS `client_id` table above, or use native HTTP OAuth (DCR). |
| `redirect_uri does not match` | `mcp-remote` bound the callback to `127.0.0.1`. Pass `--host localhost`; delete `~/.mcp-auth/` and reconnect. |
| Silent `mcp-remote` OAuth failure | You used `--static-oauth-client-id` (not a real flag — ignored). Use `--static-oauth-client-info '{"client_id":"…"}'`. |
| First response slow (5–15s) | Cold start; the backend spins down when idle. Retries are fast. |
| Nothing returns, no error | Anonymous per-IP throttle. Back off and retry. |

## Conventions

- **Anonymous is read-only.** `/mcp/*` never mutates state. Only `complete_step` /
  `reset_tutorial_progress` (authenticated, `write` scope) and `/mcp-admin/*` mutate state.
- **Prefer `format: "markdown"` on `get_tutorial_step`.** It is the default and uses far fewer tokens than HTML.
- **Lowercase slugs.** Slugs are lowercased server-side, but pass them lowercase.
- **Shared resource.** Respect the per-IP throttle; a `429`/silent stall means back off.

## Full reference

- End-user quickstart (all clients, incl. Joule Work Desktop / Joule Studio): [docs/end-users/mcp-quickstart.md](../../docs/end-users/mcp-quickstart.md)
- Per-tool parameter & return shapes: [docs/developers/reference/mcp-server.md](../../docs/developers/reference/mcp-server.md)
