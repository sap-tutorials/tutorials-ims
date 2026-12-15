# Joule Chat — Admin Settings Runbook

A how-to for the model selection and **Tutorial Grounding (RAG)** panels in the Joule Chat Settings tile.

## Where to find it

Admin UI → **Joule Chat Settings** tile (`/admin-ui/#joule`) → model fields at the top, **Tutorial Grounding (RAG)** panel below.

## Settings reference

Model fields are validated server-side against the SAP AI Core catalog plus live-discovered models; an unknown ID is rejected with HTTP 400. See [Joule architecture - 3-tier model routing](../architecture/joule.md#_3-tier-model-routing-and-validation-3349).

| Setting | What it does | Recommended |
|---------|-------------|-------------|
| Primary / Chat Model (`modelName`) | Model for interactive Joule chat; also the fallback for the other two tiers. Chosen from a validated SAP AI Core dropdown. | `gpt-6.1-terra` (default; blank = default) |
| Reasoning / Grading Model (`reasoningModelName`) | Override for Code Check, free-text / challenge grading, freshness detector, AI quiz authoring, explainers, OS-variant generation. Blank = inherit primary. | blank, or `gpt-6.1-sol` |
| Batch / Classification Model (`batchModelName`) | Override for high-volume background jobs (KG concept extraction, blog / news / category classifiers, community labels). Blank = inherit primary. | blank, or `gpt-6-luna` |
| Enable Vector Grounding (`ragEnabled`) | Master switch. When off, the `getRelevantSteps` chat tool is not registered. | On in DEV; on in PROD once seeded |
| Embedding Model (`embeddingModel`) | AI Core model used for both indexing and query embeddings. | `text-embedding-3-small` |
| Top K Steps (`embeddingTopK`) | Max number of step matches the tool returns per query. | `4` |
| Minimum Similarity Score (`embeddingMinScore`) | Cosine similarity floor; below this, matches are dropped. | `0.7` |
| Enable Joule Memory (`memoryEnabled`) | Master switch for individual developer profile memory across Joule chat, `/me/#joule-memory`, and authenticated MCP tools (`get_my_memories`, `manage_my_memories`). | `false` (ships dark; enable on DEV first) |
| Allow opt-in automatic capture from chat (`memoryImplicitCaptureEnabled`) | Platform kill-switch for background/implicit capture. Even when on, implicit capture remains off per user until they explicitly opt in. | `true` |
| Max active memories per developer (`maxMemoriesPerUser`) | Per-user cap on active atomic memories (`10`–`250`, max 240 chars each). UI warns at 90%. | `100` |
| Per-turn prompt token budget (`memoryTokenBudget`) | Max estimated tokens (`200`–`2000`, ~4 chars/token) injected inside `<developer_profile_data>` per chat turn. | `800` |

## Joule Memory rollout and kill-switch (#3476)

- **Default OFF:** `ChatSettings.memoryEnabled` defaults to `false`. Toggle **Enable Joule Memory** on in `/admin-ui/#joule` and save — no redeploy or restart is required.
- **Disabling platform-wide:** Turning **Enable Joule Memory** off immediately stops prompt injection, unregisters the `manage_developer_memory` chat tool, and rejects new write/settings calls with `503`. Existing users retain full read, JSON/Markdown export, and **Clear All** data-erasure rights on `/me/#joule-memory` and via MCP (`get_my_memories`, `manage_my_memories(action='clear_all')`).
- **Implicit-capture kill-switch:** Turning **Allow opt-in automatic capture from chat** (`memoryImplicitCaptureEnabled`) off disables background/implicit capture platform-wide while keeping explicit *"Joule, remember..."* / *"Forget..."* commands active.

## First-time seeding

1. Toggle **Enable Vector Grounding** on.
2. Click **Seed Embeddings Now**. The button confirms with "Seeding queued — check stats below in a few minutes."
3. Watch the **Coverage** panel until `embeddedSteps == totalSteps`.

## Recovering from drift

The hourly reconciliation cron at minute `:17` re-embeds any step whose `contentHash` has changed and fills in any missing rows. You usually don't need to do anything.

For a forced full re-embed, click **Seed Embeddings Now** again — it idempotently upserts all steps for active slugs.

## Reading the stats panel

`GET /admin/embeddings/stats` returns:

- `activeManifest` — version of the content manifest currently embedded
- `slugs` / `slugsWithEmbeddings` — tutorials in the manifest vs. tutorials that have at least one embedded step
- `totalSteps` / `embeddedSteps` — global step counts
- `missing` — steps in the manifest that have no embedding row yet
- `stale` — steps whose `contentHash` no longer matches the embedding row's `contentHash`
- `lastRun` — most recent reconciliation cron timestamp + status

When `missing` and `stale` both reach 0, coverage is complete.

## Rolling back

Toggle **Enable Vector Grounding** off. The `getRelevantSteps` tool is removed from the chat at the next request — no restart needed. Embeddings stay on disk so you can roll forward without re-seeding.

## Rotating the embedding model

1. Change **Embedding Model** to the new model ID.
2. Click **Seed Embeddings Now** to re-embed every step under the new model.
3. The query path filters by the current `embeddingModel`, so old-model rows are silently skipped at query time and don't affect results.
4. Old-model rows are **not** automatically cleaned up — `pruneOrphanEmbeddings` only deletes rows for tutorials that have left the active manifest, not rows for stale models. If you want to reclaim the space, run a manual `DELETE FROM "com_sap_developers_ims_TutorialEmbedding" WHERE "embeddingModel" != 'text-embedding-3-small'` (substituting the new model name). Until you do, old-model rows are inert: they cost storage but not query latency.

## Related

- [Joule Chat Architecture](../architecture/joule.md)
- [Build Architecture](../architecture/build.md)
