using { com.sap.developers.ims as ims } from '../db/schema';

@path: '/credential-worker'
@requires: 'CredentialRotationWorker'
service CredentialWorkerService {
  type TargetMetadata {
    ID: UUID;
    cfApi: String(200);
    version: Integer;
    environment: String(4);
    profile: String(32);
    orgGuid: UUID;
    spaceGuid: UUID;
    serviceGuid: UUID;
    oldKeyGuid: UUID;
    servicePlanGuid: UUID;
    serviceOfferingGuid: UUID;
    serviceBrokerGuid: UUID;
    serviceName: String(120);
    keyName: String(120);
  }
  type JobTicket {
    ID                    : UUID;
    targetId              : UUID;
    targetVersion         : Integer;
    environment           : String(4);
    serviceName           : String(120);
    keyName               : String(120);
    requestedBy           : String(255);
    createdAt             : Timestamp;
    updatedAt             : Timestamp;
    status                : String(40);
    revision              : Integer;
    claimId               : UUID;
    claimedBy             : String(255);
    creationReservedAt    : Timestamp;
    creationJobGuid       : UUID;
    replacementKeyGuid    : UUID;
    proofReference        : UUID;
    errorCode             : String(64);
    targetSnapshot        : LargeString;
  }
  action registerServiceKeyTarget(
    ID: UUID, cfApi: String(200), version: Integer, environment: String(4), profile: String(32),
    orgGuid: UUID, spaceGuid: UUID, serviceGuid: UUID, oldKeyGuid: UUID,
    servicePlanGuid: UUID, serviceOfferingGuid: UUID, serviceBrokerGuid: UUID,
    serviceName: String(120), keyName: String(120)
  ) returns TargetMetadata;
  action claimServiceKeyJob() returns JobTicket;
  action getServiceKeyJob(ID: UUID, claimId: UUID) returns JobTicket;
  action reserveServiceKeyCreation(ID: UUID, claimId: UUID) returns { reserved: Boolean; };
  action recordServiceKeyJob(ID: UUID, claimId: UUID, event: String(40), jobGuid: UUID,
    keyGuid: UUID, proofReference: UUID, errorCode: String(64)) returns JobTicket;
}
