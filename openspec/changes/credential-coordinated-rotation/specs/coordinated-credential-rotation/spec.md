## ADDED Requirements

### Requirement: Complete approved dependency scope before operational mutation
The system SHALL require a versioned owner-approved manifest identifying the provider credential, every known actual destination, every consuming runtime/CI scope, tracking targets, continuity rules and executable verification/recovery capabilities. Discovery hints SHALL NOT count as complete mapping. Unknown consumers, unapproved scope changes, unsupported targets or missing required capabilities MUST block new operational mutations before replacement creation or destination writes.

These gates apply to coordinated operations, not authorized manual Admin store-only value updates. Manual updates SHALL preserve access controls, verify the store write and explicitly decline coordinated propagation/rotation claims; they SHALL NOT supply evidence that satisfies coordinated readiness or retirement.

#### Scenario: Unmapped local or CI copy
- **WHEN** discovery identifies an unreviewed copy or indirect secret consumer
- **THEN** readiness fails with a metadata-only blocker and no credential is created, changed or retired

#### Scenario: Unsupported provider continuity
- **WHEN** a provider or consumer has no verified overlap/drain/recovery capability
- **THEN** the entire selected rotation remains plan-only rather than skipping that target

#### Scenario: Environment isolation
- **WHEN** a DEV rotation manifest omits unrelated PROD resources that use different credentials
- **THEN** the system does not copy the DEV replacement into PROD

### Requirement: Verified propagation to every required destination
The system SHALL update every manifest-required destination and verify the replacement in the correct namespace and scope. A successful store response or update timestamp alone MUST NOT satisfy verification. Credential Store read-back comparisons SHALL remain in memory; write-only stores SHALL require trusted consumer proofs bound to the run and destination.

#### Scenario: Credential Store plus GitHub
- **WHEN** a credential has both destinations in its approved scope
- **THEN** both updates and their respective read-back/consumer proofs are required before propagation succeeds

#### Scenario: Silent write failure
- **WHEN** a store reports success but read-back or its consumer proof observes the old credential
- **THEN** propagation remains incomplete and old-provider retirement is blocked

### Requirement: End-to-end runtime and CI verification
The system SHALL require fresh replacement-identity and functional checks for every required consumer, including all approved traffic-serving instances and CI scopes. Local cache invalidation alone MUST NOT satisfy other instances. Drain, reload, pools, signing/key-retention and workflow requirements SHALL be evaluated by their reviewed adapters.

#### Scenario: Stale second instance
- **WHEN** one application instance consumes the replacement and another still consumes the old credential
- **THEN** consumer verification fails and both provider credentials are retained

#### Scenario: Consumer set changes
- **WHEN** an app scales/restarts or a workflow/consumer scope changes after verification
- **THEN** the affected evidence is invalidated and readiness/proofs are re-established before retirement

### Requirement: Tracking reconciliation is part of completion
The system SHALL reconcile every required environment-specific tracking record with verified cutover time, owner, provider expiry when known, and run evidence. `lastRotatedAt` SHALL represent a verified propagation event, not replacement creation or an unchecked write. Retirement and everywhere-verified completion MUST remain blocked while required tracking reconciliation is pending; timestamps alone SHALL NOT prove retirement.

#### Scenario: HANA write fails after store cutover
- **WHEN** destination and consumer checks pass but HANA reconciliation fails
- **THEN** the run reports reconciliation-required, retains the old credential and does not report completed

#### Scenario: Wrong database binding
- **WHEN** the runner's metadata binding does not match an approved target environment
- **THEN** the metadata write is rejected without silently retargeting or writing another environment

### Requirement: Explicit retirement and full completion predicate
The system SHALL retire the old credential only after all required propagation, consumer, drain and tracking checks pass, scope/evidence remain current, and the operator explicitly approves retirement. Everywhere-verified completion SHALL additionally require provider retirement/rejection evidence, post-retirement consumer checks, final tracking reconciliation and no pending side effects or cleanup.

#### Scenario: One required target lacks evidence
- **WHEN** retirement is requested with one missing or expired destination/consumer proof
- **THEN** the system refuses retirement even if other targets passed

#### Scenario: Post-retirement check fails
- **WHEN** the provider has retired the old credential but a final consumer or metadata check fails
- **THEN** the run remains recovery-required, preserves the active replacement and does not claim completion or attempt impossible rollback to the retired credential

### Requirement: Recoverable partial side effects and concurrency control
The system SHALL record secret-free intent before each side effect, enforce active-run ownership, and reconcile ambiguous results on resume. Recovery MUST check current destination identity and scope before writes. Partial propagation SHALL retain old/new overlap; rollback SHALL restore and verify every changed destination and consumer before replacement cleanup. Unrelated concurrent writes MUST block overwrite.

#### Scenario: Crash between store write and receipt
- **WHEN** execution stops after a destination update but before its receipt is recorded
- **THEN** resume reconciles the live identity using approved access/proofs and does not blindly repeat or assume the update

#### Scenario: Another operator changes a destination
- **WHEN** recovery observes a value/identity belonging to neither this run's old nor replacement credential
- **THEN** it stops without overwriting that destination or retiring either run credential

#### Scenario: Rollback spans two destinations
- **WHEN** a partial cutover changed Credential Store and GitHub and rollback is approved while the old credential remains valid
- **THEN** both stores and all affected consumers are restored and verified, tracking is reconciled, and only then is the unused replacement removed

### Requirement: No bypass through legacy CLI or Admin shortcuts
The system SHALL apply the operational readiness/completion policy to new real CLI rotations and Admin automatic rotation/credential clearing paths. Until coordinated execution is supported for a credential, those paths MUST return actionable blockers before mutation rather than claim full rotation. Authorized manual Admin value updates SHALL remain available as store-only operations with read-back, local cache invalidation and audit, without changing verified `lastRotatedAt` or claiming other destinations/consumers are updated. Existing authorization and externally managed alias restrictions SHALL remain enforced. Read-only inventory, historical checkpoints, metadata/configuration edits and isolated canary rehearsals SHALL remain available.

#### Scenario: Authorized manual credential update
- **WHEN** an Admin saves a credential value manually in Credential Store
- **THEN** the selected store entry is updated and read back, local caches are invalidated, the write is audited, and the UI explains that other copies/cached consumers may still need updating
- **AND** existing verified rotation history is preserved and no coordinated completion or provider retirement is implied

#### Scenario: Admin self-generated key has shared CI copies
- **WHEN** an Admin attempts a direct rotate action without a ready coordinated scope
- **THEN** no store value changes and the response directs the operator to the coordinated workflow

#### Scenario: Legacy CI-only acknowledgement
- **WHEN** an operational CLI call supplies only a legacy CI-only confirmation without the new complete-scope evidence
- **THEN** it cannot bypass readiness for creation, propagation or retirement

#### Scenario: Historical completed run
- **WHEN** the operator reads a pre-existing AI CI completed checkpoint
- **THEN** its original scoped evidence remains readable but it is not labeled everywhere-verified

### Requirement: Secret-free evidence and least-privilege execution
The coordinator SHALL run outside the public backend using approved least-privilege bindings and narrowly scoped operations. New manifests, checkpoints, receipts, logs and errors MUST exclude plaintext credentials, private keys and credential-derived fingerprints. Evidence SHALL contain only approved identities, run/challenge references, timestamps, statuses and verification references. Local secret file updates SHALL require an explicitly authorized destination adapter and SHALL NOT be inferred from broad repository access.

#### Scenario: Adapter throws credential-bearing error
- **WHEN** a provider/store operation returns an error containing credential material
- **THEN** the coordinator emits only a sanitized error code and safe destination/run context

#### Scenario: Read-back verification
- **WHEN** Credential Store replacement identity is verified
- **THEN** the value comparison occurs in memory and neither value nor hash is saved in run artifacts

### Requirement: Operational acceptance before real use
The system SHALL remain unavailable for further operational rotations until the selected credential's complete scope has passed approved isolated DEV acceptance, including propagation across relevant destinations, multiple consumers where applicable, metadata reconciliation, retirement, induced failure/restart, rollback and secret-leak tests. Acceptance for one provider or scope MUST NOT enable unsupported scopes. Documentation SHALL distinguish implemented readiness, plan-only providers, monitoring deployment and approved live use.

#### Scenario: Monitoring deployment succeeds
- **WHEN** the inventory/Admin monitoring changes deploy successfully to DEV
- **THEN** that deployment alone does not enable or certify coordinated rotation

#### Scenario: Full isolated acceptance passes
- **WHEN** the complete selected scope and its adapters pass approved acceptance and the operator approves a real run
- **THEN** the tool can operate within that scope while unsupported or unknown scopes remain blocked
