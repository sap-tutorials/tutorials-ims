using { com.sap.developers.ims as ims } from './schema';
using { cuid, managed } from '@sap/cds/common';

namespace com.sap.developers.ims;

// Verified token identifiers are separate from the legacy issuer/subject links.
// Generic service writes cannot establish ownership or approve authority.
@readonly
@cds.persistence.journal
@assert.unique.providerPrincipal: [issuer, zoneId, origin, principalId]
entity VerifiedPrincipals : cuid, managed {
  user          : Association to ims.Users @mandatory;
  @mandatory
  kind          : String(8) enum { xsuaa; ias; };
  issuer        : String(512) @mandatory;
  zoneId        : String(64) @mandatory;
  origin        : String(255) @mandatory;
  principalId   : String(255) @mandatory;
  firstSeenAt   : Timestamp;
  lastSeenAt    : Timestamp;
  observedRoles : array of String(80);
  revokedAt     : Timestamp;
  @readonly
  roleGrants    : Composition of many PrincipalRoleGrants on roleGrants.principal = $self;
}

@readonly
@cds.persistence.journal
@assert.unique.principalRole: [principal, role]
entity PrincipalRoleGrants : cuid, managed {
  principal    : Association to VerifiedPrincipals @mandatory;
  @mandatory
  role         : String(80) enum {
    Admin;
    SuperAdmin;
    ContentAuthor;
    TutorialAuthor      = 'Tutorial.Author';
    KnowledgeGraphAdmin = 'KnowledgeGraph.Admin';
    PreRelease          = 'Tutorial.PreRelease';
  };
  approvedAt   : Timestamp @mandatory;
  approvedBy   : UUID @mandatory;
  reason       : String(500) @mandatory;
  expiresAt    : Timestamp;
  revokedAt    : Timestamp;
}

// Minimal security decision, deliberately outside the owner composition.
// Contains no provider identifier, owner ID, profile or grants.
@readonly
@cds.persistence.journal
@assert.unique.erasedPrincipal: [keyId, fingerprint]
entity PrincipalErasureDecisions : cuid {
  keyId       : String(32) @mandatory;
  fingerprint : String(64) @mandatory;
  erasedAt    : Timestamp @mandatory;
}

extend ims.Users with {
  @readonly
  anonymizedAt : Timestamp;
  @readonly
  verifiedPrincipals : Composition of many VerifiedPrincipals on verifiedPrincipals.user = $self;
}
