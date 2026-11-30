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
