sap.ui.define([], function () {
  "use strict";
  return {
    summary: function (warning) {
      if (warning.reason === "missing-value") return "Credential value missing or unavailable";
      if (warning.reason === "missing-history") return "Rotation history missing or invalid — record a verified rotation";
      if (warning.reason === "policy-metadata") return "Rotation policy metadata needs review";
      if (warning.reason === "rotation-age") {
        return warning.severity === "CRITICAL"
          ? "30-day rotation deadline reached or overdue"
          : warning.daysRemaining == null ? "Rotation due — review the 30-day deadline"
          : "Rotation due — " + warning.daysRemaining + " day(s) to the 30-day deadline";
      }
      if (warning.daysRemaining == null) return "Credential needs review";
      if (warning.daysRemaining < 0) return "Expired " + Math.abs(warning.daysRemaining) + " day(s) ago";
      return warning.daysRemaining === 0 ? "Expires today" : "Expires in " + warning.daysRemaining + " day(s)";
    }
  };
});
