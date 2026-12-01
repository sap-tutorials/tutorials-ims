namespace com.sap.developers.ims;

// Private controlled-runner history. No service projection, auto-exposure, value,
// fingerprint, credential binding material, or seed data.
entity CredentialRotationTracking {
  key runId               : UUID;
  key targetId            : String(96);
  manifestIdentity        : String(64);
  environment             : String(4);
  spaceGuid               : UUID;
  serviceGuid             : UUID;
  bindingGuid             : UUID;
  databaseSchema          : String(127);
  secretId                : UUID;
  alias                   : String(120);
  oldReference            : UUID;
  replacementReference    : UUID;
  beforeLastRotatedAt      : Timestamp;
  beforeRotationOwner      : String(120);
  beforeExpiresAt          : Date;
  beforeModifiedAt         : Timestamp;
  expectedLastRotatedAt    : Timestamp;
  expectedRotationOwner    : String(120);
  expectedExpiresAt        : Date;
  expectedModifiedAt       : Timestamp;
  stage                   : String(40);
  cutoverAt               : Timestamp;
  receipts                : LargeString;
}

// Whole-run state is distinct from target reconciliation. Strict metadata-only
// checkpoint/manifest JSON is validated by the controlled runner before storage.
entity CredentialRotationRuns {
  key runId               : UUID;
  targetId                : String(96);
  manifestIdentity        : String(64);
  environment             : String(4);
  spaceGuid               : UUID;
  serviceGuid             : UUID;
  bindingGuid             : UUID;
  databaseSchema          : String(127);
  secretId                : UUID;
  alias                   : String(120);
  revision                : Integer;
  phase                   : String(40);
  updatedAt               : Timestamp;
  manifest                : LargeString;
  checkpoint              : LargeString;
}

// Repository-specific proof-run metadata only; no tickets, tokens or comparisons.
entity CredentialRotationProofJournals {
  key runId               : UUID;
  key repositoryId        : String(20);
  targetId                : String(96);
  manifestIdentity        : String(64);
  environment             : String(4);
  spaceGuid               : UUID;
  serviceGuid             : UUID;
  bindingGuid             : UUID;
  databaseSchema          : String(127);
  secretId                : UUID;
  alias                   : String(120);
  repository              : String(256);
  ownerId                 : String(20);
  revision                : Integer;
  updatedAt               : Timestamp;
  journal                 : LargeString;
}

// Provider deletion metadata only. Missing job identity remains unresolved; no
// native credential material, tokens, value-derived fingerprints or service API.
entity CredentialRotationProviderJournals {
  key runId               : UUID;
  targetId                : String(96);
  manifestIdentity        : String(64);
  environment             : String(4);
  spaceGuid               : UUID;
  serviceGuid             : UUID;
  bindingGuid             : UUID;
  databaseSchema          : String(127);
  secretId                : UUID;
  alias                   : String(120);
  revision                : Integer;
  updatedAt               : Timestamp;
  journal                 : LargeString;
}

// One row per physical resource in the approved central lease authority.
// Expired held rows are never automatically transferred or cleared.
entity CredentialRotationResourceLeases {
  key resourceId          : UUID;
  controlId               : UUID;
  environment             : String(4);
  spaceGuid               : UUID;
  serviceGuid             : UUID;
  bindingGuid             : UUID;
  databaseSchema          : String(127);
  revision                : Integer;
  leaseEpoch              : Integer;
  status                  : String(16);
  runId                   : UUID;
  manifestIdentity        : String(64);
  actorId                 : UUID;
  leaseId                 : UUID;
  expiresAt               : Timestamp;
}

// Registered metadata only. Worker registration is separate from Admin requests;
// neither a row nor a queued request establishes operational acceptance.
@assert.unique.physicalKey: [ cfApi, serviceGuid, oldKeyGuid ]
entity ServiceKeyRotationTargets {
  key ID                  : UUID;
  cfApi                   : String(200);
  version                 : Integer;
  environment             : String(4);
  profile                 : String(32);
  orgGuid                 : UUID;
  spaceGuid               : UUID;
  serviceGuid             : UUID;
  oldKeyGuid              : UUID;
  servicePlanGuid         : UUID;
  serviceOfferingGuid     : UUID;
  serviceBrokerGuid       : UUID;
  serviceName             : String(120);
  keyName                 : String(120);
}

// Durable control-plane requests, not generic cron locks or credential custody.
entity ServiceKeyRotationJobs {
  key ID                  : UUID;
  targetId                : UUID;
  targetVersion           : Integer;
  environment             : String(4);
  serviceName             : String(120);
  keyName                 : String(120);
  requestedBy             : String(255);
  createdAt               : Timestamp;
  updatedAt               : Timestamp;
  status                  : String(40);
  revision                : Integer;
  claimId                 : UUID;
  claimedBy               : String(255);
  creationReservedAt      : Timestamp;
  creationJobGuid         : UUID;
  replacementKeyGuid      : UUID;
  proofReference          : UUID;
  errorCode               : String(64);
  targetSnapshot          : LargeString;
}
