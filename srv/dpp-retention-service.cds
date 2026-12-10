using {
  sap.ilm.blocking,
  sap.ilm.destruction,
  sap.ilm.Condition,
  sap.ilm.ReferenceDate
} from '../db/dpi';

@requires: ['DataRetentionManagerUser', 'Admin']
@protocol: 'rest'
@impl: './dpp-retention-service.js'
service sap.ilm.RetentionService @(path: '/dpp/retention') {

  @cds.persistence.exists
  @cds.persistence.skip
  entity ![i18n-files] {
    key file : String;
  }

  @readonly
  @cds.persistence.exists
  @cds.persistence.skip
  entity iLMObjects : blocking, destruction {
    key iLMObjectName      : String;
        isILMObjectEnabled : Boolean;
  }

  function organizationAttributeValues() returns many {
    organizationAttributeValue            : String;
    organizationAttributeValueDescription : String;
  };

  action dataSubjectEndOfBusiness(
    applicationName     : String,
    iLMObjectName       : String,
    dataSubjectRoleName : String,
    dataSubjectId       : String
  ) returns {
    dataSubjectExpired          : Boolean;
    dataSubjectNotExpiredReason : String;
  };

  action dataSubjectOrganizationAttributeValues(
    applicationName           : String,
    iLMObjectName             : String,
    dataSubjectRoleName       : String,
    dataSubjectId             : String,
    organizationAttributeName : String
  ) returns many {
    organizationAttributeValue : String;
  };

  action dataSubjectLatestRetentionStartDates(
    applicationName            : String,
    dataSubjectRoleName        : String,
    dataSubjectId              : String,
    organizationAttributeName  : String,
    organizationAttributeValue : String,
    referenceDateName          : String,
    iLMObjectName              : String,
    retentionSet               : many {
      retentionSetId : String;
      conditionSet   : many Condition;
    }
  ) returns array of {
    retentionSetId     : String;
    retentionStartDate : String;
  };

  action dataSubjectILMObjectInstanceBlocking(
    applicationName     : String,
    dataSubjectRoleName : String,
    iLMObjectName       : String,
    dataSubjectId       : String,
    maxDeletionDate     : String
  ) returns Integer;

  action dataSubjectBlocking(
    applicationName     : String,
    dataSubjectRoleName : String,
    dataSubjectId       : String,
    maxDeletionDate     : String
  ) returns String;

  action dataSubjectBlockingAsyncCallback(
    requestId   : String,
    status      : String,
    message     : String,
    requestType : String
  ) returns String;

  action dataSubjectsILMObjectInstancesDestroying(
    applicationName     : String,
    dataSubjectRoleName : String,
    iLMObjectName       : String
  ) returns String;

  action dataSubjectsDestroying(
    applicationName     : String,
    dataSubjectRoleName : String
  ) returns String;

  action dataSubjectsEndOfResidence(
    applicationName     : String,
    iLMObjectName       : String,
    dataSubjectRoleName : String,
    referenceDates      : many ReferenceDate
  ) returns {
    success             : many {
      dataSubjectId : String;
    };
    nonConfirmCondition : many {
      dataSubjectId : String;
    };
  };

  action dataSubjectsEndOfResidenceConfirmation(
    applicationName     : String,
    iLMObjectName       : String,
    dataSubjectRoleName : String,
    dataSubjects        : many {
      dataSubjectId : String;
    },
    @mandatory
    referenceDates      : many ReferenceDate
  ) returns many {
    dataSubjectId : String;
  };

  action dataSubjectInformation(
    applicationName     : String,
    dataSubjectRoleName : String,
    dataSubjects        : many {
      dataSubjectId : String;
    }
  ) returns many {
    dataSubjectId : String;
    emailId       : String;
    name          : String;
  };
}
