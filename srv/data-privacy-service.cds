@requires : 'Admin'
service DataPrivacyService @(path : '/admin/data-privacy') {
  function exportDataSubject(userId : String) returns LargeString;

  function getDpiConfig() returns {
    launchpadUrl        : String;
    informationEndpoint : String;
    retentionEndpoint   : String;
    exportEndpoint      : String;
    ilmObjectCount      : Integer;
  };

  action setDpiLaunchpadUrl(launchpadUrl : String) returns {
    launchpadUrl : String;
  };
}
