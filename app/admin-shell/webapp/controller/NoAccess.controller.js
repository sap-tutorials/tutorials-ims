sap.ui.define([
  "sap/ui/core/mvc/Controller"
], function (Controller) {
  "use strict";
  return Controller.extend("sap.tutorials.admin.shell.controller.NoAccess", {
    onBackHome: function () {
      window.location.assign("/");
    },

    onSignOut: function () {
      window.location.assign("/logout");
    }
  });
});
