// Admin metadata control only. Provider credentials and execution never enter UI.
sap.ui.define([
  "sap/m/Dialog", "sap/m/Button", "sap/m/Select", "sap/ui/core/Item", "sap/m/VBox", "sap/m/Text", "sap/m/MessageBox"
], function (Dialog, Button, Select, Item, VBox, Text, MessageBox) {
  "use strict";
  var UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
  var STATES = ["QUEUED", "CLAIMED", "ORIGINAL_VERIFIED", "CREATE_RESERVED", "CREATE_ACCEPTED", "PREPARED", "APPLYING", "CUTOVER_VERIFIED", "BLOCKED", "FAILED", "RECONCILIATION_REQUIRED"];
  async function read(url) {
    var response = await fetch(url, { credentials: "include", cache: "no-store" });
    if (!response.ok) throw new Error("Job metadata is unavailable."); return response.json();
  }
  function monitor(ID) {
    if (!UUID.test(ID)) throw new Error("Invalid job ID.");
    var text = new Text({ text: "Loading job status…" }), timer = null, closed = false, started = Date.now();
    var dialog = new Dialog({ title: "BTP service-key rotation job", contentWidth: "36rem", content: [text],
      endButton: new Button({ text: "Close", press: function () { closed = true; clearTimeout(timer); dialog.close(); dialog.destroy(); } }) });
    async function refresh() {
      try {
        var job = await read("/admin/ServiceKeyRotationJobs(" + ID + ")?$select=ID,status,updatedAt,creationJobGuid,replacementKeyGuid,errorCode");
        if (closed) return;
        if (STATES.indexOf(job.status) === -1) throw new Error("Invalid job status.");
        text.setText("Job: " + ID + "\nStatus: " + job.status +
          (job.status === "CUTOVER_VERIFIED" ? "\nCutover verified. Original key retained; retirement requires separate approval." : "") +
          (job.status === "RECONCILIATION_REQUIRED" ? "\nExternal work may be unresolved. Do not retry key creation or retire either key." : ""));
        if (["CUTOVER_VERIFIED", "BLOCKED", "FAILED", "RECONCILIATION_REQUIRED"].indexOf(job.status) !== -1) return;
        if (Date.now() - started > 600000) { text.setText("Job " + ID + " is still running. Reopen Monitor job to continue; execution was not cancelled."); return; }
        timer = setTimeout(refresh, 2000);
      } catch { if (!closed) text.setText("Status unavailable. Refresh the job log before retrying; this does not cancel execution."); }
    }
    dialog.open(); refresh();
  }
  return {
    onMonitor: function (contexts) {
      var ID = contexts && contexts[0] && contexts[0].getProperty("ID");
      if (UUID.test(ID)) monitor(ID); else MessageBox.error("Select a service-key job.");
    },
    onStart: async function () {
      try {
        var data = await read("/admin/ServiceKeyRotationTargets?$select=ID,environment,serviceName,keyName");
        var targets = data.value || [];
        if (!targets.length) { MessageBox.information("No service-key targets are registered. Configure the controlled worker and approved DEV scope first."); return; }
        var select = new Select({ items: targets.map(function (target) { return new Item({ key: target.ID, text: target.environment + " / " + target.serviceName + " / " + target.keyName }); }) });
        var busy = false;
        var dialog = new Dialog({ title: "Start BTP service-key rotation", contentWidth: "38rem", content: [new VBox({ items: [
          new Text({ text: "The controlled worker must validate the complete registered scope before creating a replacement or updating copies. The original key will not be retired automatically." }), select
        ] })], beginButton: new Button({ text: "Request job", type: "Emphasized", press: async function () {
          if (busy) return; busy = true;
          try {
            var targetId = select.getSelectedKey(); if (!UUID.test(targetId)) throw new Error("Select a registered target.");
            var csrfResponse = await fetch("/admin/", { credentials: "include", headers: { "x-csrf-token": "fetch" } });
            var response = await fetch("/admin/requestServiceKeyRotation", { method: "POST", credentials: "include",
              headers: { "content-type": "application/json", "x-csrf-token": csrfResponse.headers.get("x-csrf-token") || "fetch" }, body: JSON.stringify({ targetId: targetId }) });
            if (!response.ok) throw new Error("Job request could not be confirmed.");
            var result = await response.json(); if (!UUID.test(result.ID)) throw new Error("Invalid job reply.");
            dialog.close(); dialog.destroy(); monitor(result.ID);
          } catch { MessageBox.error("Job request could not be confirmed. Refresh the job log before retrying; do not assume no job was created."); }
          finally { busy = false; }
        } }), endButton: new Button({ text: "Cancel", press: function () { dialog.close(); dialog.destroy(); } }) });
        dialog.open();
      } catch { MessageBox.error("Registered service-key targets could not be loaded."); }
    }
  };
});
