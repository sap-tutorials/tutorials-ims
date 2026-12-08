aspect sap.ilm.destruction {
  ilmEarliestDestructionDate : Date  @UI.HiddenFilter  @PersonalData.FieldSemantics: 'EndOfRetentionDate'  @title: 'Earliest Destruction Date';
  ilmLatestDestructionDate   : Date  @UI.HiddenFilter  @title: 'Latest Destruction Date';
}

aspect sap.ilm.blocking {
  dppBlockingDate : Date  @UI.HiddenFilter  @PersonalData.FieldSemantics: 'BlockingDate'  @title: 'Record Blocked';
}

type sap.ilm.Condition : {
  conditionFieldName  : String;
  conditionFieldValue : String;
}

type sap.ilm.SelectionCriteria {
  name       : String;
  value      : String;
  valueRange : {
    ![from] : String;
    to      : String;
  };
}

type sap.ilm.ReferenceDate {
  referenceDateName                 : String;
  organizationAttributeResidenceSet : many {
    organizationAttributeName  : String;
    organizationAttributeValue : String;
    residenceSet               : many {
      retentionStartDate : String;
      conditionSet       : many sap.ilm.Condition;
    };
  };
}

// Durable per-(ILM object, data subject) blocking & retention-window state for
// BTP Data Privacy Integration (/dpp/information & /dpp/retention, #977).
// Kept in a dedicated journaled table so blocking/destruction dates do not
// mutate the 12 underlying personal-data .hdbmigrationtable definitions or
// break UNION/GROUP-BY analytics views.
@cds.persistence.journal
entity com.sap.developers.ims.DpiRetentionStates {
  key iLMObjectName              : String(120);
  key dataSubjectId              : String(255);
      dataSubjectRoleName        : String(80) default 'Developer';
      dppBlockingDate            : Date;
      ilmEarliestDestructionDate : Date;
      ilmLatestDestructionDate   : Date;
      blockedRecordCount         : Integer default 0;
      updatedAt                  : Timestamp @cds.on.insert: $now @cds.on.update: $now;
}
