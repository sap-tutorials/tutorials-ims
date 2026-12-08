sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "sap/ui/model/json/JSONModel",
  "sap/m/MessageBox",
  "sap/m/MessageToast"
], function (Controller, JSONModel, MessageBox, MessageToast) {
  "use strict";
  return Controller.extend("sap.tutorials.admin.shell.controller.Privacy", {
    onInit: function () {
      this.getView().setModel(new JSONModel({ records: [] }), "history");
      this.getView().setModel(new JSONModel({
        launchpadUrl: "",
        informationEndpoint: "/dpp/information",
        retentionEndpoint: "/dpp/retention/iLMObjects",
        exportEndpoint: "/admin/data-privacy/exportDataSubject",
        ilmObjectCount: 0,
        statusText: "",
        statusType: "Information"
      }), "dpi");
      this._loadDpiConfig();
    },

    _loadDpiConfig: function () {
      var oDpiModel = this.getView().getModel("dpi");
      fetch("/admin/data-privacy/getDpiConfig()", {
        method: "GET",
        credentials: "include",
        headers: { "Accept": "application/json" }
      }).then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      }).then(function (data) {
        oDpiModel.setProperty("/launchpadUrl", data.launchpadUrl || "");
        if (data.informationEndpoint) oDpiModel.setProperty("/informationEndpoint", data.informationEndpoint);
        if (data.retentionEndpoint) oDpiModel.setProperty("/retentionEndpoint", data.retentionEndpoint);
        if (typeof data.ilmObjectCount === "number") oDpiModel.setProperty("/ilmObjectCount", data.ilmObjectCount);
      }).catch(function () {
        // Non-fatal on initial load
      });
    },

    onSaveDpiUrl: function () {
      var oDpiModel = this.getView().getModel("dpi");
      var sUrl = (this.byId("dpiUrlInput").getValue() || "").trim();
      if (sUrl && !/^https:\/\/\S+$/i.test(sUrl)) {
        MessageBox.warning("Enter a valid https:// URL for the BTP DPI Launchpad (or leave blank to clear).");
        return;
      }
      fetch("/admin/data-privacy/setDpiLaunchpadUrl", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json"
        },
        body: JSON.stringify({ launchpadUrl: sUrl })
      }).then(function (res) {
        if (!res.ok) {
          return res.json().catch(function () { return {}; }).then(function (err) {
            throw new Error((err && err.error && err.error.message) || ("HTTP " + res.status));
          });
        }
        return res.json();
      }).then(function (data) {
        oDpiModel.setProperty("/launchpadUrl", (data && data.launchpadUrl) || sUrl);
        oDpiModel.setProperty("/statusType", "Success");
        oDpiModel.setProperty("/statusText", sUrl
          ? "Saved BTP DPI Launchpad URL to ImsConfig (dpi.launchpad.url)."
          : "Cleared BTP DPI Launchpad URL.");
        MessageToast.show("BTP DPI Launchpad URL saved");
      }).catch(function (err) {
        MessageBox.error("Failed to save DPI URL: " + err.message);
      });
    },

    onOpenDpiUi: function () {
      var sUrl = (this.getView().getModel("dpi").getProperty("/launchpadUrl") || "").trim();
      if (!sUrl) {
        MessageBox.information("Configure the BTP DPI Launchpad URL first to open SAP BTP Data Privacy Integration.");
        return;
      }
      window.open(sUrl, "_blank", "noopener,noreferrer");
    },

    onVerifyDpiInfo: function () {
      var oDpiModel = this.getView().getModel("dpi");
      fetch("/dpp/information", {
        method: "GET",
        credentials: "include",
        headers: { "Accept": "application/json" }
      }).then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      }).then(function (doc) {
        var aEntities = (doc && Array.isArray(doc.value)) ? doc.value.map(function (e) { return e.name; }) : [];
        oDpiModel.setProperty("/statusType", "Success");
        oDpiModel.setProperty(
          "/statusText",
          "sap.dpp.InformationService (/dpp/information) is healthy — " +
            aEntities.length + " Personal Data entities exposed: " + aEntities.join(", ")
        );
      }).catch(function (err) {
        oDpiModel.setProperty("/statusType", "Error");
        oDpiModel.setProperty("/statusText", "Failed to verify /dpp/information: " + err.message);
      });
    },

    onVerifyDpiRetention: function () {
      var oDpiModel = this.getView().getModel("dpi");
      fetch("/dpp/retention/iLMObjects", {
        method: "GET",
        credentials: "include",
        headers: { "Accept": "application/json" }
      }).then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      }).then(function (doc) {
        var aObjects = Array.isArray(doc) ? doc : (doc && Array.isArray(doc.value) ? doc.value : []);
        var aNames = aObjects.map(function (o) { return o.iLMObjectName; });
        oDpiModel.setProperty("/statusType", "Success");
        oDpiModel.setProperty(
          "/statusText",
          "sap.ilm.RetentionService (/dpp/retention/iLMObjects) is healthy — " +
            aNames.length + " ILM retention objects active: " + aNames.join(", ")
        );
      }).catch(function (err) {
        oDpiModel.setProperty("/statusType", "Error");
        oDpiModel.setProperty("/statusText", "Failed to verify /dpp/retention/iLMObjects: " + err.message);
      });
    },

    onSearchUser: function () {
      var sapId = this.byId("sapIdInput").getValue();
      if (!sapId) { MessageBox.warning("Enter a SAP ID"); return; }
      var oModel = this.getOwnerComponent().getModel("admin");
      var oFunc = oModel.bindContext("/findByAccountNumber(...)");
      oFunc.setParameter("sapId", sapId);
      oFunc.execute().then(function () {
        var oResult = oFunc.getBoundContext().getObject();
        this.getView().getModel("history").setProperty("/records", oResult.value || []);
      }.bind(this)).catch(function (err) {
        MessageBox.error("Search failed: " + err.message);
      });
    },

    onDownloadGdprJson: function () {
      var sUserId = (this.byId("sapIdInput").getValue() || "").trim();
      if (!sUserId) {
        MessageBox.warning("Enter a SAP ID or User UUID in Step 1 first");
        return;
      }
      var sEncoded = encodeURIComponent(sUserId.replace(/'/g, "''"));
      var sUrl = "/admin/data-privacy/exportDataSubject(userId='" + sEncoded + "')";
      fetch(sUrl, {
        method: "GET",
        credentials: "include",
        headers: { "Accept": "application/json" }
      }).then(function (res) {
        if (!res.ok) {
          return res.json().catch(function () { return {}; }).then(function (err) {
            throw new Error((err && err.error && err.error.message) || ("HTTP " + res.status));
          });
        }
        return res.json();
      }).then(function (payload) {
        var sRaw = typeof payload === "string" ? payload : (payload && payload.value);
        if (!sRaw) throw new Error("Empty export payload returned");
        var oExport = JSON.parse(sRaw);
        var sPretty = JSON.stringify(oExport, null, 2);
        var blob = new Blob([sPretty], { type: "application/json" });
        var link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        var sSafeId = sUserId.replace(/[^a-zA-Z0-9_-]/g, "_");
        link.download = "gdpr-export-" + sSafeId + ".json";
        link.click();
        var iSections = Array.isArray(oExport.sections) ? oExport.sections.length : 0;
        MessageToast.show("Downloaded GDPR export (" + iSections + " personal-data sections)");
      }).catch(function (err) {
        MessageBox.error("GDPR export failed: " + err.message);
      });
    },

    onDownloadCsv: function () {
      var records = this.getView().getModel("history").getProperty("/records");
      if (!records.length) { MessageBox.information("No data to export"); return; }
      var header = "Date,Type,Title,Status\n";
      var rows = records.map(function (r) {
        return [r.completionDate, r.taskType, r.titleSnapshot, r.status].join(",");
      }).join("\n");
      var blob = new Blob([header + rows], { type: "text/csv" });
      var link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "user-history.csv";
      link.click();
    },

    onAnonymize: function () {
      var sapId = this.byId("sapIdInput").getValue();
      var dsrNumber = this.byId("dsrInput").getValue();
      if (!sapId) { MessageBox.warning("SAP ID required"); return; }
      MessageBox.confirm("This will permanently anonymize all data for " + sapId + ". Continue?", {
        title: "Confirm Anonymization",
        onClose: function (action) {
          if (action !== MessageBox.Action.OK) return;
          var oModel = this.getOwnerComponent().getModel("admin");
          var oAction;
          if (dsrNumber) {
            oAction = oModel.bindContext("/anonymizeByDsrRequest(...)");
            oAction.setParameter("sapId", sapId);
            oAction.setParameter("dsrRequestNumber", dsrNumber);
          } else {
            oAction = oModel.bindContext("/anonymizeUser(...)");
            oAction.setParameter("sapId", sapId);
          }
          oAction.execute().then(function () {
            MessageToast.show("User anonymized successfully");
            this.getView().getModel("history").setProperty("/records", []);
          }.bind(this)).catch(function (err) {
            MessageBox.error("Anonymization failed: " + err.message);
          });
        }.bind(this)
      });
    },

    onWizardComplete: function () {}
  });
});
