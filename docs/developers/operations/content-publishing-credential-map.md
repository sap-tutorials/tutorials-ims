# Content-publishing credential dependencies — DEV mapping

**Read-only baseline: November 30, 2026. Not a complete approved rotation scope.**
The operator approved full DEV safeguard deployment and read-only content-publishing
mapping. This does not authorize fixture/key creation, writes, live rotation, runner
provisioning, production access, or production changes.

## Confirmed live metadata and presence

- DEV inventory at 06:42 UTC: **70 CF binding/key records**, 15 repository secrets,
  75 unknown histories, 73 unassigned owners. Unknown histories are not proven overdue.
- Namespace used by the Credential Store client: **`tutorials`**.
- An in-memory presence check at 06:44 UTC verified the existing main DEV backend's
  app/space/service/binding identity before authenticating through that binding.
  **`CONTENT_API_KEY` was present; `CONTENT_API_KEY_QA` was absent in that context.**
  No values, lengths, hashes, certificates or authentication material were printed
  or saved. No keys or values were created, updated or removed.
- This check did not use local hybrid bindings or contact PROD. It did not prove
  CI/runtime value equality, QA effective fallback state, or any consumer's fresh
  authentication. Deployment may replace bindings, so recheck the final binding
  identities/presence before later acceptance.
- A post-deploy check at **07:45 UTC** discovered and verified the current main DEV
  binding rather than reusing the old ID. The result was unchanged: main alias present,
  QA alias absent in that verified context. Values/hashes were again not displayed
  or saved; QA effective fallback and CI/runtime equality remain unverified.
- Repository secret metadata lists both aliases. Store update timestamps:
  `CONTENT_API_KEY`: July 23; `CONTENT_API_KEY_QA`: July 25. These timestamps do not
  prove issuance, verified rotation history, or current credential age.
- Visible repository environments `dev` and `github-pages` each list zero
  environment secrets. Organization-secret visibility and other repositories remain
  outside this mapping; no unsupported source is inferred absent.

The DEV `tutorials-credstore` service instance is bound to main/QA/MCP backends,
the approuter, `devtoberfest-planner-srv`, and `codejam-event-hub`, and has a named
key. **Service access is context, not proof of publishing-alias consumption.**
No source in the separate `srv-mcp` implementation directly references either
publishing alias; that alone does not prove no transitive/external consumer.

## Source-confirmed dependency hints

The source scanner inspected all 19 workflow files on the DEV baseline. It found
these four actual expression references, with no indirect/forwarded/environment
override gaps in the inspected sources:

| Alias | Workflow and job | Scope concern |
|---|---|---|
| `CONTENT_API_KEY` | `deploy.yml`, `deploy` | Publish-endpoint smoke targets DEV or PROD. |
| `CONTENT_API_KEY` | `rebuild-content.yml`, `rebuild` | Target selection routes publishing to DEV or PROD. |
| `CONTENT_API_KEY_QA` | `rebuild-content-qa.yml`, `rebuild-qa` | QA-channel publishing and failure reporting. |
| `CONTENT_API_KEY_QA` | `rebuild-content.yml`, `rebuild` | QA-target conditional selects the QA alias. |

`content-drift-check.yml` retains plain-text `api_key_secret` output assignments,
but deliberately supplies an empty publish key. These are not actual secret
expression reads, and are not counted as publishing credential consumers.

**The shared repository alias for DEV/PROD blocks a DEV-only live cutover assumption.**
It is not evidence that their runtime values match; equality was not inspected.
The first approved rehearsal must use isolated fixtures, or an explicitly reviewed
environment-separation design before touching the shared live credential.

| Runtime/client dependency | Behavior requiring verification |
|---|---|
| `packages/content/content-store.js` / main srv | Credential Store first, environment fallback, per-process 5-minute resolver cache; timing-safe bearer check protects publishing/rollback and related write paths. |
| `srv-qa/server.js` | Same resolver for `CONTENT_API_KEY_QA`; QA hash feeds additionally support scoped XSUAA reads. Missing store value alone does not establish effective runtime absence. |
| `approuter/lib/img-cdn-heal.js` | Resolves `CONTENT_API_KEY` and sends it on outbound `/content/image` requests. Verify the approuter's own resolver/cache/instance state; do not trigger a healing write for this read-only mapping. |
| `scripts/publish-content.ts`, backfill clients | Environment-supplied publishing copies; workstation/runner ownership and copies are not enumerated by source scans. |
| `scripts/fetch-tutorials.ts`, parsers/validation and deploy helpers | Additional supplied key/call paths exist; distinguish active consumers from optional best-effort calls during owner review. |
| Main `srv/lib/mcp-admin-tools.js` | SuperAdmin-gated synthetic publish path checks `process.env.CONTENT_API_KEY` presence, not resolved credential equality. Track its environment-only configuration dependency without treating it as a fresh bearer proof. |

The main/QA/approuter apps reported one running web instance each at the baseline;
this is not stable container identity, fresh per-instance consumption evidence, or
post-deploy verification. The separately deployed MCP MTA is not covered by the
main deploy; do not infer it was updated from the safeguard deployment.

## Outstanding blockers before an approved manifest can be ready

1. Confirm owners, actual aliases/copies and sharing boundaries, including the
   repository alias's DEV/PROD routes, local/runner copies and outside-project access.
2. Explain/verify QA effective resolution: store alias absent in the main verified
   DEV context, CI alias exists, environment fallback and QA binding-specific access
   remain unverified. Do not populate the store from guesses or clear warnings by dates.
3. Map authenticated HANA tracking records and history through explicitly verified
   DEV access. This baseline did not read or change HANA rows or use the stored hybrid
   profile. A CF target alone does not establish a metadata DB target.
4. Obtain least-privilege runner bindings and approved isolated fixture destinations;
   no identity, permissions or fixture is provisioned by this mapping.
5. Implement trusted write-only GitHub consumer proofs, backend/approuter instance
   identity checks, cache/reload/drain and scale-change detection without write-producing
   "health" probes. Public GET success and source references are not credential proofs.
6. Implement full propagation, tracking reconciliation, partial-write recovery,
   rollback and post-retirement forward recovery; preserve the existing operational gate.

The source scanner returns `completeLiveMapping: false` even when its source gaps
list is empty. It emits only aliases, workflow/job identifiers, coarse locations and
safe gap codes—not expressions, shell payloads or secret material.

The metadata-only raw baselines are ignored local reports under `.credential-rotation/`:
`inventory-dev-20261130-064200Z.json` and `content-workflow-map-20261130-065100Z.json`.
Their filenames are unique; the true observation times are in the report metadata.
Neither report is an execution manifest or approval.

## Verification of mapping code

Eleven scoped unit files passed for this increment: **242 passed, one
platform-specific symlink test skipped**. The new source-discovery tests disable
external CLI access and cover direct/conditional/bracket secret references,
workflow-level inheritance, indirect access, reusable forwarding, environment
precedence, literal/comment false positives and malformed/cyclic input.
Public manifest identity ordering now uses locale-independent comparisons, with
a regression proving runner locale cannot change the metadata digest. No
coordinated real-provider execution or complete live mapping is claimed.
