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
