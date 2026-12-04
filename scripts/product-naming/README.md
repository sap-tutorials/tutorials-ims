# Non-tutorial product naming

This workflow implements the inventory and proposal stage of the
[product naming plan](../../docs/developers/operations/product-naming-update-plan.md).
It uses the 27 approved Tranche 1/2 names and never writes to a database or
rewrites source files. It requires no LLM or AI Core calls.

`registry.json` is the versioned executable mapping. Its old names, new names,
first-mention forms and workbook hash match the author's source snapshot.
The one additional legacy spelling is `SAP BTP Kyma Runtime`.
The parent name is not a blanket rule for every BTP mention.
For existing BAIP abbreviations in database display text, the report also offers
an expansion to SAP Business AI Platform as an **editorial proposal requiring
review**. This is separate from the 27 approved literal mappings. BTP cockpit,
CLI and unrelated product references are not rewritten by that suggestion.

## Local source and cached database content

From the feature worktree in PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy RemoteSigned -File scripts/quiet-run.ps1 node scripts/product-naming/audit.cjs --sources --build-data hugo/data
```

To inspect fresher generated data from another local checkout, pass its absolute
`hugo/data` path instead. Generated files are inputs only; do not edit them.
The report records their build dates and distinguishes them from live database
exports. Cached records always require review, including lookup of their current
key where the feed omits IDs.

Outputs default to `.quiet-logs/product-naming/report.md` and `changeset.json`.
They include all 27 mapping counts, before/after proposals, preserved technical
occurrences, broad unmapped BTP/BAIP text and input coverage. Zero matches
means zero in these inputs, not absence from the entire site.

## Existing database records

Confirm the **binding**, not just `cf target`, identifies the intended environment.
The primary checkout's binding and current CF target can differ. Use an existing
binding in the intended checkout, without creating service keys.

```powershell
powershell -NoProfile -ExecutionPolicy RemoteSigned -File scripts/quiet-run.ps1 node node_modules/@sap/cds-dk/bin/cds.js bind --exec -- node scripts/product-naming/export.cjs .quiet-logs/product-naming/homepage-export.json --entities HomepageShelves,VerbDefinitions,ShelfDefinitions,HomepageFeaturedTopics,HomepageForYouCandidates
powershell -NoProfile -ExecutionPolicy RemoteSigned -File scripts/quiet-run.ps1 node node_modules/@sap/cds-dk/bin/cds.js bind --exec -- node scripts/product-naming/export.cjs .quiet-logs/product-naming/taxonomy-export.json --entities Tags,Categories,Concepts,ConceptAliases
powershell -NoProfile -ExecutionPolicy RemoteSigned -File scripts/quiet-run.ps1 node node_modules/@sap/cds-dk/bin/cds.js bind --exec -- node scripts/product-naming/export.cjs .quiet-logs/product-naming/channel-export.json --entities Channels,ChannelCollections
powershell -NoProfile -ExecutionPolicy RemoteSigned -File scripts/quiet-run.ps1 node scripts/product-naming/audit.cjs --sources --input .quiet-logs/product-naming/homepage-export.json --input .quiet-logs/product-naming/taxonomy-export.json --input .quiet-logs/product-naming/channel-export.json
```

The exporter runs SELECT queries only against 24 entities: shelves, verb/shelf
definitions, recommendations, featured topics, tags, categories, concepts,
collections, missions/groups, channels, advocates, events, community blogs,
learning journeys, Discovery missions, videos, API docs, samples, help docs,
community events and concept aliases. `HomepageConfig` has configuration
identifiers and URLs rather than descriptive fields; it is intentionally excluded.
Tutorial content and user progress are excluded.

The map validates every entity, ID key and text field against the loaded CDS
model before querying. Large text is read separately and consumed immediately;
the export aborts on an unsupported LOB representation rather than omitting it.
The database model is loaded independently of sibling QA/MCP service models.

## Review and publication

- `REPLACE` means a literal suggestion from an approved entry. It does **not**
  authorize a live write. Prose fields use full first-mention forms.
- `NEEDS_REVIEW` includes generic platform wording, combined Cloud Foundry
  runtime/environment labels, unknown editions, overlong names, cached data,
  externally ingested text, profile/event owner text and deliberate aliases.
- `KEEP` identifies technical/quoted occurrences. Destinations, code examples,
  IDs, slugs, titlePath, hashes and progress associations stay unchanged.

Do not pass these reports to the historical `scripts/btp-audit/apply.cjs` or use
its classifier. Its older rules and field map do not implement this migration.
Apply reviewed records through their supported editorial/admin workflow after
confirming the exact target, scope and current values. Ingestion-owned fields
need an upstream fix or approved persistent overlay, not a temporary DB rewrite.
Any bulk writer must enforce the expected old value **in** its UPDATE predicate.

Source deployment and persisted page publication are separate. After the
source changes and reviewed records are deployed to DEV, run the canonical
**unscoped** public-content rebuild. Verify the homepage, all seven verb hubs,
header/footer, command palette, topic/concept/channel details, related cards,
SEO and discovery outputs, runtime hydration and edge caches. Production
promotion/publication is a separate authorized step.

This inventory does not cover every unlisted/authenticated route, external
destination, historical media title, image, transcript or downloadable asset.
Use the ownership matrix in the plan for the remaining adapters and owner review.
