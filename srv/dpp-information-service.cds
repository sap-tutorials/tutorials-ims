using { com.sap.developers.ims as ims } from '../db/schema';
using from '../db/audit-logging';
using from '../db/dpi';

@requires: ['PersonalDataManagerUser', 'Admin']
@impl: './dpp-information-service.js'
service sap.dpp.InformationService @(path: '/dpp/information') {

  @readonly
  @PersonalData: {
    DataSubjectRole: 'Developer',
    EntitySemantics: 'DataSubject'
  }
  @Communication.Contact: {
    fn   : displayName,
    n    : {
      given  : firstName,
      surname: lastName
    },
    email: [{
      type   : #preferred,
      address: email
    }]
  }
  @UI.LineItem: [
    { Value: ID },
    { Value: email },
    { Value: displayName },
    { Value: firstName },
    { Value: lastName },
    { Value: sapId },
    { Value: uuid },
    { Value: githubLogin },
    { Value: khorosId },
    { Value: khorosLogin },
    { Value: createdAt },
    { Value: modifiedAt }
  ]
  @UI.FieldGroup#CAP_DPI_GENERATED: {
    Label: 'Developer Personal Data',
    Data : [
      { Value: ID },
      { Value: email },
      { Value: displayName },
      { Value: firstName },
      { Value: lastName },
      { Value: sapId },
      { Value: uuid },
      { Value: githubLogin },
      { Value: pictureUrl },
      { Value: khorosId },
      { Value: khorosLogin },
      { Value: khorosAvatarUrl },
      { Value: khorosLinkedAt },
      { Value: createdAt },
      { Value: modifiedAt }
    ]
  }
  entity Users as projection on ims.Users {
    key ID,
        uuid,
        sapId,
        firstName,
        lastName,
        email,
        displayName,
        khorosId,
        khorosLogin,
        khorosAvatarUrl,
        khorosLinkedAt,
        pictureUrl,
        githubLogin,
        createdAt,
        createdBy,
        modifiedAt,
        modifiedBy,
        taskRecords,
        prizeRecords,
        accomplishments,
        metadata,
        environmentTabs,
        null as dppBlockingDate            : Date,
        null as ilmEarliestDestructionDate : Date
  };

  @readonly
  @PersonalData: {
    EntitySemantics: 'DataSubjectDetails'
  }
  @UI.LineItem: [
    { Value: ID },
    { Value: key },
    { Value: value }
  ]
  @UI.FieldGroup#CAP_DPI_GENERATED: {
    Label: 'User Metadata',
    Data : [
      { Value: ID },
      { Value: user_ID },
      { Value: key },
      { Value: value }
    ]
  }
  entity UserMetaData as projection on ims.UserMetaData {
    key ID,
        user,
        ![key],
        value,
        null as dppBlockingDate            : Date,
        null as ilmEarliestDestructionDate : Date
  };

  @readonly
  @PersonalData: {
    EntitySemantics: 'DataSubjectDetails'
  }
  @UI.LineItem: [
    { Value: user_ID },
    { Value: deployment },
    { Value: role },
    { Value: preferredEventRegion },
    { Value: createdAt },
    { Value: modifiedAt }
  ]
  @UI.FieldGroup#CAP_DPI_GENERATED: {
    Label: 'User Learning Preferences',
    Data : [
      { Value: user_ID },
      { Value: deployment },
      { Value: role },
      { Value: preferredEventRegion },
      { Value: createdAt },
      { Value: modifiedAt }
    ]
  }
  entity UserLearningPreferences as projection on ims.UserLearningPreferences {
    key user,
        deployment,
        role,
        cloud,
        preferredEventRegion,
        createdAt,
        modifiedAt,
        null as dppBlockingDate            : Date,
        null as ilmEarliestDestructionDate : Date
  };

  @readonly
  @PersonalData: {
    EntitySemantics: 'DataSubjectDetails'
  }
  @UI.LineItem: [
    { Value: ID },
    { Value: taskType },
    { Value: status },
    { Value: progress },
    { Value: completionDate },
    { Value: titleSnapshot }
  ]
  @UI.FieldGroup#CAP_DPI_GENERATED: {
    Label: 'Task Completion Records',
    Data : [
      { Value: ID },
      { Value: user_ID },
      { Value: taskLegacyId },
      { Value: taskType },
      { Value: status },
      { Value: progress },
      { Value: completionDate },
      { Value: titleSnapshot },
      { Value: progressNote },
      { Value: createdAt },
      { Value: modifiedAt }
    ]
  }
  entity TaskRecords as projection on ims.TaskRecords {
    key ID,
        user,
        taskLegacyId,
        taskType,
        status,
        progress,
        completionTime,
        completionDate,
        contentLanguage,
        siteLanguage,
        titleSnapshot,
        progressNote,
        event.ID as event_ID,
        attemptNumber,
        createdAt,
        modifiedAt,
        null as dppBlockingDate            : Date,
        null as ilmEarliestDestructionDate : Date
  };

  @readonly
  @PersonalData: {
    EntitySemantics: 'DataSubjectDetails'
  }
  @UI.LineItem: [
    { Value: ID },
    { Value: tutorialSlug },
    { Value: stepNumber },
    { Value: verdict },
    { Value: createdAt }
  ]
  @UI.FieldGroup#CAP_DPI_GENERATED: {
    Label: 'Code Check Submissions',
    Data : [
      { Value: ID },
      { Value: user_ID },
      { Value: tutorialSlug },
      { Value: stepNumber },
      { Value: submittedCode },
      { Value: language },
      { Value: verdict },
      { Value: createdAt }
    ]
  }
  entity CodeCheckSubmissions as projection on ims.CodeCheckSubmissions {
    key ID,
        user,
        tutorialSlug,
        stepNumber,
        submittedCode,
        language,
        verdict,
        createdAt,
        modifiedAt,
        null as dppBlockingDate            : Date,
        null as ilmEarliestDestructionDate : Date
  };

  @readonly
  @PersonalData: {
    EntitySemantics: 'DataSubjectDetails'
  }
  @UI.LineItem: [
    { Value: ID },
    { Value: tutorialSlug },
    { Value: stepNumber },
    { Value: questionId },
    { Value: verdict },
    { Value: createdAt }
  ]
  @UI.FieldGroup#CAP_DPI_GENERATED: {
    Label: 'Validate Answer Submissions',
    Data : [
      { Value: ID },
      { Value: user_ID },
      { Value: tutorialSlug },
      { Value: stepNumber },
      { Value: questionId },
      { Value: submittedAnswer },
      { Value: verdict },
      { Value: createdAt }
    ]
  }
  entity ValidateAnswerSubmissions as projection on ims.ValidateAnswerSubmissions {
    key ID,
        user,
        tutorialSlug,
        stepNumber,
        questionId,
        submittedAnswer,
        verdict,
        createdAt,
        modifiedAt,
        null as dppBlockingDate            : Date,
        null as ilmEarliestDestructionDate : Date
  };

  @readonly
  @PersonalData: {
    EntitySemantics: 'DataSubjectDetails'
  }
  @UI.LineItem: [
    { Value: ID },
    { Value: authorId },
    { Value: feature },
    { Value: createdAt }
  ]
  @UI.FieldGroup#CAP_DPI_GENERATED: {
    Label: 'Author AI Requests',
    Data : [
      { Value: ID },
      { Value: authorId },
      { Value: user_ID },
      { Value: feature },
      { Value: sourceOS },
      { Value: targetOSes },
      { Value: sourceMarkdown },
      { Value: variants },
      { Value: createdAt }
    ]
  }
  entity AuthorAiRequests as projection on ims.AuthorAiRequests {
    key ID,
        authorId,
        user,
        tutorial.ID as tutorial_ID,
        feature,
        sourceOS,
        targetOSes,
        sourceMarkdown,
        variants,
        createdAt,
        modifiedAt,
        null as dppBlockingDate            : Date,
        null as ilmEarliestDestructionDate : Date
  };

  @readonly
  @PersonalData: {
    EntitySemantics: 'DataSubjectDetails'
  }
  @UI.LineItem: [
    { Value: ID },
    { Value: event_ID },
    { Value: prize_ID },
    { Value: status }
  ]
  @UI.FieldGroup#CAP_DPI_GENERATED: {
    Label: 'Prize Records',
    Data : [
      { Value: ID },
      { Value: user_ID },
      { Value: event_ID },
      { Value: prize_ID },
      { Value: status }
    ]
  }
  entity PrizeRecords as projection on ims.PrizeRecords {
    key ID,
        user,
        event.ID              as event_ID,
        prize.ID              as prize_ID,
        completionPathItem.ID as completionPathItem_ID,
        status,
        null as dppBlockingDate            : Date,
        null as ilmEarliestDestructionDate : Date
  };

  @readonly
  @PersonalData: {
    EntitySemantics: 'DataSubjectDetails'
  }
  @UI.LineItem: [
    { Value: ID },
    { Value: accomplishment_ID },
    { Value: awardedAt }
  ]
  @UI.FieldGroup#CAP_DPI_GENERATED: {
    Label: 'Accomplishment Records',
    Data : [
      { Value: ID },
      { Value: user_ID },
      { Value: accomplishment_ID },
      { Value: awardedAt }
    ]
  }
  entity AccomplishmentRecords as projection on ims.AccomplishmentRecords {
    key ID,
        user,
        accomplishment.ID as accomplishment_ID,
        awardedAt,
        null as dppBlockingDate            : Date,
        null as ilmEarliestDestructionDate : Date
  };

  @readonly
  @PersonalData: {
    EntitySemantics: 'DataSubjectDetails'
  }
  @UI.LineItem: [
    { Value: ID },
    { Value: tabName },
    { Value: tabOrder }
  ]
  @UI.FieldGroup#CAP_DPI_GENERATED: {
    Label: 'Developer Environment Tabs',
    Data : [
      { Value: ID },
      { Value: user_ID },
      { Value: tabName },
      { Value: tabOrder }
    ]
  }
  entity DeveloperEnvironmentTabs as projection on ims.DeveloperEnvironmentTabs {
    key ID,
        user,
        tabName,
        tabOrder,
        links,
        null as dppBlockingDate            : Date,
        null as ilmEarliestDestructionDate : Date
  };

  @readonly
  @PersonalData: {
    EntitySemantics: 'DataSubjectDetails'
  }
  @UI.LineItem: [
    { Value: ID },
    { Value: title },
    { Value: url },
    { Value: linkOrder }
  ]
  @UI.FieldGroup#CAP_DPI_GENERATED: {
    Label: 'Developer Environment Links',
    Data : [
      { Value: ID },
      { Value: tab_ID },
      { Value: title },
      { Value: url },
      { Value: linkOrder }
    ]
  }
  entity DeveloperEnvironmentLinks as projection on ims.DeveloperEnvironmentLinks {
    key ID,
        tab,
        title,
        url,
        linkOrder,
        null as dppBlockingDate            : Date,
        null as ilmEarliestDestructionDate : Date
  };

  @readonly
  @PersonalData: {
    EntitySemantics: 'DataSubjectDetails'
  }
  @UI.LineItem: [
    { Value: ID },
    { Value: sourceType },
    { Value: sessionRef },
    { Value: createdAt }
  ]
  @UI.FieldGroup#CAP_DPI_GENERATED: {
    Label: 'Session Favorites',
    Data : [
      { Value: ID },
      { Value: user_ID },
      { Value: sourceType },
      { Value: sessionRef },
      { Value: createdAt },
      { Value: modifiedAt }
    ]
  }
  entity SessionFavorites as projection on ims.SessionFavorites {
    key ID,
        user,
        sourceType,
        sessionRef,
        createdAt,
        modifiedAt,
        null as dppBlockingDate            : Date,
        null as ilmEarliestDestructionDate : Date
  };

  @readonly
  @PersonalData: {
    EntitySemantics: 'DataSubjectDetails'
  }
  @UI.LineItem: [
    { Value: memoryEnabled },
    { Value: autoCaptureEnabled },
    { Value: createdAt },
    { Value: modifiedAt }
  ]
  @UI.FieldGroup#CAP_DPI_GENERATED: {
    Label: 'Joule Memory Settings',
    Data : [
      { Value: user_ID },
      { Value: memoryEnabled },
      { Value: autoCaptureEnabled },
      { Value: createdAt },
      { Value: modifiedAt }
    ]
  }
  entity DeveloperMemorySettings as projection on ims.DeveloperMemorySettings {
    key user,
        memoryEnabled,
        autoCaptureEnabled,
        createdAt,
        modifiedAt,
        null as dppBlockingDate            : Date,
        null as ilmEarliestDestructionDate : Date
  };

  @readonly
  @PersonalData: {
    EntitySemantics: 'DataSubjectDetails'
  }
  @UI.LineItem: [
    { Value: ID },
    { Value: category },
    { Value: content },
    { Value: source },
    { Value: status },
    { Value: modifiedAt }
  ]
  @UI.FieldGroup#CAP_DPI_GENERATED: {
    Label: 'Joule Developer Memories',
    Data : [
      { Value: ID },
      { Value: user_ID },
      { Value: category },
      { Value: content },
      { Value: previousContent },
      { Value: source },
      { Value: status },
      { Value: createdAt },
      { Value: modifiedAt }
    ]
  }
  entity DeveloperMemories as projection on ims.DeveloperMemories {
    key ID,
        user,
        category,
        content,
        previousContent,
        source,
        status,
        createdAt,
        modifiedAt,
        null as dppBlockingDate            : Date,
        null as ilmEarliestDestructionDate : Date
  };

  // #3664 — Metadata-only projection (excludes binary bundleGzip BLOB so DPI
  // personal-data exports stay HANA-safe and never stream gzip bytes).
  @readonly
  @PersonalData: {
    EntitySemantics: 'DataSubjectDetails'
  }
  @UI.LineItem: [
    { Value: ID },
    { Value: fileCount },
    { Value: rawBytes },
    { Value: lastClient },
    { Value: isCustomized },
    { Value: lastAccessedAt },
    { Value: expiresAt }
  ]
  @UI.FieldGroup#CAP_DPI_GENERATED: {
    Label: 'ABAP Cloud Playground Workspaces',
    Data : [
      { Value: ID },
      { Value: user_ID },
      { Value: fileCount },
      { Value: rawBytes },
      { Value: lastClient },
      { Value: isCustomized },
      { Value: lastAccessedAt },
      { Value: expiresAt },
      { Value: objectSummaryJson },
      { Value: createdAt },
      { Value: modifiedAt }
    ]
  }
  entity AbapPlaygroundWorkspaces as projection on ims.AbapPlaygroundWorkspaces {
    key ID,
        user,
        fileCount,
        rawBytes,
        lastClient,
        isCustomized,
        lastAccessedAt,
        expiresAt,
        objectSummaryJson,
        createdAt,
        modifiedAt,
        null as dppBlockingDate            : Date,
        null as ilmEarliestDestructionDate : Date
  };
}

annotate sap.dpp.InformationService.Users with {
  ID                         @PersonalData.FieldSemantics: 'DataSubjectID';
  uuid                       @PersonalData.IsPotentiallyPersonal;
  sapId                      @PersonalData.IsPotentiallyPersonal;
  firstName                  @PersonalData.IsPotentiallyPersonal;
  lastName                   @PersonalData.IsPotentiallyPersonal;
  email                      @PersonalData.IsPotentiallyPersonal;
  displayName                @PersonalData.IsPotentiallyPersonal;
  khorosId                   @PersonalData.IsPotentiallyPersonal;
  khorosLogin                @PersonalData.IsPotentiallyPersonal;
  khorosAvatarUrl            @PersonalData.IsPotentiallyPersonal;
  pictureUrl                 @PersonalData.IsPotentiallyPersonal;
  githubLogin                @PersonalData.IsPotentiallyPersonal;
  dppBlockingDate            @UI.HiddenFilter @PersonalData.FieldSemantics: 'BlockingDate';
  ilmEarliestDestructionDate @UI.HiddenFilter @PersonalData.FieldSemantics: 'EndOfRetentionDate';
};

annotate sap.dpp.InformationService.UserMetaData with {
  user                       @PersonalData.FieldSemantics: 'DataSubjectID';
  value                      @PersonalData.IsPotentiallyPersonal;
  dppBlockingDate            @UI.HiddenFilter @PersonalData.FieldSemantics: 'BlockingDate';
  ilmEarliestDestructionDate @UI.HiddenFilter @PersonalData.FieldSemantics: 'EndOfRetentionDate';
};

annotate sap.dpp.InformationService.UserLearningPreferences with {
  user                       @PersonalData.FieldSemantics: 'DataSubjectID';
  dppBlockingDate            @UI.HiddenFilter @PersonalData.FieldSemantics: 'BlockingDate';
  ilmEarliestDestructionDate @UI.HiddenFilter @PersonalData.FieldSemantics: 'EndOfRetentionDate';
};

annotate sap.dpp.InformationService.TaskRecords with {
  user                       @PersonalData.FieldSemantics: 'DataSubjectID';
  completionDate             @PersonalData.FieldSemantics: 'EndOfBusinessDate';
  progressNote               @PersonalData.IsPotentiallyPersonal;
  dppBlockingDate            @UI.HiddenFilter @PersonalData.FieldSemantics: 'BlockingDate';
  ilmEarliestDestructionDate @UI.HiddenFilter @PersonalData.FieldSemantics: 'EndOfRetentionDate';
};

annotate sap.dpp.InformationService.CodeCheckSubmissions with {
  user                       @PersonalData.FieldSemantics: 'DataSubjectID';
  submittedCode              @PersonalData.IsPotentiallyPersonal;
  createdAt                  @PersonalData.FieldSemantics: 'EndOfBusinessDate';
  dppBlockingDate            @UI.HiddenFilter @PersonalData.FieldSemantics: 'BlockingDate';
  ilmEarliestDestructionDate @UI.HiddenFilter @PersonalData.FieldSemantics: 'EndOfRetentionDate';
};

annotate sap.dpp.InformationService.ValidateAnswerSubmissions with {
  user                       @PersonalData.FieldSemantics: 'DataSubjectID';
  submittedAnswer            @PersonalData.IsPotentiallyPersonal;
  createdAt                  @PersonalData.FieldSemantics: 'EndOfBusinessDate';
  dppBlockingDate            @UI.HiddenFilter @PersonalData.FieldSemantics: 'BlockingDate';
  ilmEarliestDestructionDate @UI.HiddenFilter @PersonalData.FieldSemantics: 'EndOfRetentionDate';
};

annotate sap.dpp.InformationService.AuthorAiRequests with {
  authorId                   @PersonalData.FieldSemantics: 'DataSubjectID';
  sourceMarkdown             @PersonalData.IsPotentiallyPersonal;
  variants                   @PersonalData.IsPotentiallyPersonal;
  createdAt                  @PersonalData.FieldSemantics: 'EndOfBusinessDate';
  dppBlockingDate            @UI.HiddenFilter @PersonalData.FieldSemantics: 'BlockingDate';
  ilmEarliestDestructionDate @UI.HiddenFilter @PersonalData.FieldSemantics: 'EndOfRetentionDate';
};

annotate sap.dpp.InformationService.PrizeRecords with {
  user                       @PersonalData.FieldSemantics: 'DataSubjectID';
  dppBlockingDate            @UI.HiddenFilter @PersonalData.FieldSemantics: 'BlockingDate';
  ilmEarliestDestructionDate @UI.HiddenFilter @PersonalData.FieldSemantics: 'EndOfRetentionDate';
};

annotate sap.dpp.InformationService.AccomplishmentRecords with {
  user                       @PersonalData.FieldSemantics: 'DataSubjectID';
  awardedAt                  @PersonalData.FieldSemantics: 'EndOfBusinessDate';
  dppBlockingDate            @UI.HiddenFilter @PersonalData.FieldSemantics: 'BlockingDate';
  ilmEarliestDestructionDate @UI.HiddenFilter @PersonalData.FieldSemantics: 'EndOfRetentionDate';
};

annotate sap.dpp.InformationService.DeveloperEnvironmentTabs with {
  user                       @PersonalData.FieldSemantics: 'DataSubjectID';
  tabName                    @PersonalData.IsPotentiallyPersonal;
  dppBlockingDate            @UI.HiddenFilter @PersonalData.FieldSemantics: 'BlockingDate';
  ilmEarliestDestructionDate @UI.HiddenFilter @PersonalData.FieldSemantics: 'EndOfRetentionDate';
};

annotate sap.dpp.InformationService.DeveloperEnvironmentLinks with {
  tab                        @PersonalData.FieldSemantics: 'DataSubjectID';
  title                      @PersonalData.IsPotentiallyPersonal;
  url                        @PersonalData.IsPotentiallyPersonal;
  dppBlockingDate            @UI.HiddenFilter @PersonalData.FieldSemantics: 'BlockingDate';
  ilmEarliestDestructionDate @UI.HiddenFilter @PersonalData.FieldSemantics: 'EndOfRetentionDate';
};

annotate sap.dpp.InformationService.SessionFavorites with {
  user                       @PersonalData.FieldSemantics: 'DataSubjectID';
  sessionRef                 @PersonalData.IsPotentiallyPersonal;
  createdAt                  @PersonalData.FieldSemantics: 'EndOfBusinessDate';
  dppBlockingDate            @UI.HiddenFilter @PersonalData.FieldSemantics: 'BlockingDate';
  ilmEarliestDestructionDate @UI.HiddenFilter @PersonalData.FieldSemantics: 'EndOfRetentionDate';
};

annotate sap.dpp.InformationService.DeveloperMemorySettings with {
  user                       @PersonalData.FieldSemantics: 'DataSubjectID';
  dppBlockingDate            @UI.HiddenFilter @PersonalData.FieldSemantics: 'BlockingDate';
  ilmEarliestDestructionDate @UI.HiddenFilter @PersonalData.FieldSemantics: 'EndOfRetentionDate';
};

annotate sap.dpp.InformationService.DeveloperMemories with {
  user                       @PersonalData.FieldSemantics: 'DataSubjectID';
  content                    @PersonalData.IsPotentiallyPersonal;
  previousContent            @PersonalData.IsPotentiallyPersonal;
  modifiedAt                 @PersonalData.FieldSemantics: 'EndOfBusinessDate';
  dppBlockingDate            @UI.HiddenFilter @PersonalData.FieldSemantics: 'BlockingDate';
  ilmEarliestDestructionDate @UI.HiddenFilter @PersonalData.FieldSemantics: 'EndOfRetentionDate';
};

annotate sap.dpp.InformationService.AbapPlaygroundWorkspaces with {
  user                       @PersonalData.FieldSemantics: 'DataSubjectID';
  objectSummaryJson          @PersonalData.IsPotentiallyPersonal;
  lastAccessedAt             @PersonalData.FieldSemantics: 'EndOfBusinessDate';
  dppBlockingDate            @UI.HiddenFilter @PersonalData.FieldSemantics: 'BlockingDate';
  ilmEarliestDestructionDate @UI.HiddenFilter @PersonalData.FieldSemantics: 'EndOfRetentionDate';
};
