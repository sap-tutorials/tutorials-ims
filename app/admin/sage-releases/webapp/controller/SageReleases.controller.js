sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "sap/ui/core/Fragment",
  "sap/ui/model/json/JSONModel",
  "sap/ui/model/Filter",
  "sap/m/MessageToast",
  "sap/m/MessageBox",
  "sap/tutorials/admin/shell/lib/odata-batch"
], function (Controller, Fragment, JSONModel, Filter, MessageToast, MessageBox, odataBatch) {
  "use strict";

  var MAX_VSIX_BYTES = 35 * 1024 * 1024;

  function formatBytes(bytes) {
    var n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return "";
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / (1024 * 1024)).toFixed(2) + " MB";
  }

  function formatDate(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.toISOString().slice(0, 10);
  }

  function inferVersionFromFilename(name) {
    var m = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.vsix$/i.exec(String(name || ""));
    return m ? m[1] : "";
  }

  function readFileAsBase64(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        var res = String(reader.result || "");
        var comma = res.indexOf(",");
        resolve(comma !== -1 ? res.slice(comma + 1) : res);
      };
      reader.onerror = function () {
        reject(reader.error || new Error("Could not read selected file"));
      };
      reader.readAsDataURL(file);
    });
  }

  return Controller.extend("sap.tutorials.admin.sageReleases.controller.SageReleases", {
    onInit: function () {
      this._pendingFile = null;
      this.getView().setModel(new JSONModel({ items: [] }), "releases");
      this.getView().setModel(new JSONModel({}), "dialog");
      this._loadReleases();
    },

    _loadReleases: function () {
      var oModel = this.getView().getModel("releases");
      fetch("/admin/SageReleases?$orderby=isLatest desc,publishedAt desc,version desc", {
        credentials: "include",
        headers: { "Accept": "application/json" }
      })
        .then(function (res) {
          if (!res.ok) throw new Error("HTTP " + res.status);
          return res.json();
        })
        .then(function (body) {
          var items = (body.value || []).map(function (row) {
            row.statusText = row.isLatest ? "Latest" : "Archived";
            row.statusState = row.isLatest ? "Success" : "None";
            row.statusIcon = row.isLatest ? "sap-icon://accept" : "";
            row.policyText = row.isRequired ? "Required" : "Recommended";
            row.policyState = row.isRequired ? "Error" : "Information";
            row.policyIcon = row.isRequired ? "sap-icon://alert" : "sap-icon://hint";
            if (row.hasAsset) {
              var sizeStr = formatBytes(row.byteSize);
              row.assetBadgeText = (row.filename || ("sage-" + row.version + ".vsix")) + (sizeStr ? " (" + sizeStr + ")" : "");
              row.assetBadgeState = "Success";
              row.assetBadgeIcon = "sap-icon://attachment";
              row.hashSummary = row.contentHash ? "SHA-256: " + row.contentHash.slice(0, 16) + "…" : "";
            } else {
              row.assetBadgeText = "No .vsix uploaded";
              row.assetBadgeState = "Warning";
              row.assetBadgeIcon = "sap-icon://alert";
              row.hashSummary = "";
            }
            row.publishedAtFormatted = formatDate(row.publishedAt);
            return row;
          });
          oModel.setData({ items: items });
        })
        .catch(function (err) {
          MessageToast.show("Failed to load SAGE releases: " + err.message);
        });
    },

    onRefresh: function () {
      this._loadReleases();
    },

    onSearch: function (oEvent) {
      var query = String(oEvent.getParameter("newValue") || "").trim().toLowerCase();
      var binding = this.byId("sageReleasesTable").getBinding("items");
      if (!query) {
        binding.filter([], "Application");
        return;
      }
      var filters = ["version", "title", "filename", "releaseNotes"].map(function (field) {
        return new Filter({
          path: field,
          test: function (val) {
            return String(val || "").toLowerCase().indexOf(query) !== -1;
          }
        });
      });
      binding.filter([new Filter({ filters: filters, and: false })], "Application");
    },

    onAdd: function () {
      this._pendingFile = null;
      var items = this.getView().getModel("releases").getProperty("/items") || [];
      this.getView().getModel("dialog").setData({
        dialogTitle: this.getView().getModel("i18n").getResourceBundle().getText("dialogTitleAdd"),
        isNew: true,
        busy: false,
        ID: null,
        version: "",
        title: "",
        releaseNotes: "",
        isLatest: items.length === 0,
        isRequired: false,
        selectedFileLabel: "No file chosen"
      });
      this._openDialog();
    },

    onEdit: function (oEvent) {
      this._pendingFile = null;
      var row = oEvent.getSource().getBindingContext("releases").getObject();
      this.getView().getModel("dialog").setData({
        dialogTitle: this.getView().getModel("i18n").getResourceBundle().getText("dialogTitleEdit"),
        isNew: false,
        busy: false,
        ID: row.ID,
        version: row.version || "",
        title: row.title || "",
        releaseNotes: row.releaseNotes || "",
        isLatest: Boolean(row.isLatest),
        isRequired: Boolean(row.isRequired),
        selectedFileLabel: row.hasAsset ? (row.filename || "Uploaded") : "No file chosen"
      });
      this._openDialog();
    },

    onDialogChooseFile: function () {
      var self = this;
      this._pickVsixFile(function (file) {
        self._pendingFile = file;
        var model = self.getView().getModel("dialog");
        model.setProperty("/selectedFileLabel", file.name + " (" + formatBytes(file.size) + ")");
        if (!model.getProperty("/version")) {
          var inferred = inferVersionFromFilename(file.name);
          if (inferred) {
            model.setProperty("/version", inferred);
            if (!model.getProperty("/title")) {
              model.setProperty("/title", "SAGE " + inferred);
            }
          }
        }
      });
    },

    _pickVsixFile: function (onPicked) {
      var input = document.createElement("input");
      input.type = "file";
      input.accept = ".vsix,application/octet-stream";
      input.style.display = "none";
      document.body.appendChild(input);
      input.addEventListener("change", function () {
        try {
          var file = input.files && input.files[0];
          if (!file) return;
          if (!/\.vsix$/i.test(file.name)) {
            MessageBox.error("Please select a .vsix extension package.");
            return;
          }
          if (file.size > MAX_VSIX_BYTES) {
            MessageBox.error("VSIX package is too large (max 35 MB).");
            return;
          }
          onPicked(file);
        } finally {
          input.remove();
        }
      });
      input.click();
    },

    onDialogSave: function () {
      var self = this;
      var model = this.getView().getModel("dialog");
      var data = model.getData();
      var version = String(data.version || "").trim();
      if (!version) {
        MessageBox.error("Version is required (e.g. 2.0.8).");
        return;
      }
      model.setProperty("/busy", true);
      var payload = {
        version: version,
        title: data.title || ("SAGE " + version.replace(/^[vV]/, "")),
        releaseNotes: data.releaseNotes || null,
        isLatest: Boolean(data.isLatest),
        isRequired: Boolean(data.isRequired)
      };

      this._withCsrf(function (token) {
        if (data.isNew) {
          return fetch("/admin/SageReleases", {
            method: "POST",
            credentials: "include",
            headers: {
              "Content-Type": "application/json",
              "Accept": "application/json",
              "x-csrf-token": token
            },
            body: JSON.stringify(payload)
          }).then(function (res) {
            if (!res.ok) {
              return res.text().then(function (t) { throw new Error("HTTP " + res.status + ": " + t); });
            }
            return res.json();
          });
        }
        return odataBatch.batchWrite({
          fetchFn: fetch,
          service: "/admin/",
          url: "SageReleases(" + data.ID + ")",
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "x-csrf-token": token
          },
          body: payload
        }).then(function (res) {
          if (res && res.ok === false) throw new Error("HTTP " + res.status);
          return { ID: data.ID };
        });
      })
        .then(function (saved) {
          var targetId = (saved && saved.ID) || data.ID;
          if (self._pendingFile && targetId) {
            return self._uploadVsixToRelease(targetId, self._pendingFile);
          }
          return null;
        })
        .then(function () {
          self._pendingFile = null;
          model.setProperty("/busy", false);
          self._oDialog.close();
          MessageToast.show("SAGE release saved.");
          self._loadReleases();
        })
        .catch(function (err) {
          model.setProperty("/busy", false);
          MessageBox.error("Save failed: " + (err && err.message ? err.message : err));
        });
    },

    onDialogCancel: function () {
      this._pendingFile = null;
      this._oDialog.close();
    },

    onUploadRow: function (oEvent) {
      var self = this;
      var row = oEvent.getSource().getBindingContext("releases").getObject();
      this._pickVsixFile(function (file) {
        MessageToast.show("Uploading " + file.name + "…");
        self._uploadVsixToRelease(row.ID, file)
          .then(function () {
            MessageToast.show("Uploaded " + file.name + " to Object Store.");
            self._loadReleases();
          })
          .catch(function (err) {
            MessageBox.error("Upload failed: " + (err && err.message ? err.message : err));
          });
      });
    },

    _uploadVsixToRelease: function (releaseId, file) {
      var self = this;
      return readFileAsBase64(file).then(function (fileBase64) {
        return self._withCsrf(function (token) {
          return fetch("/admin/sage-releases/" + encodeURIComponent(releaseId) + "/upload", {
            method: "POST",
            credentials: "include",
            headers: {
              "Content-Type": "application/json",
              "Accept": "application/json",
              "x-csrf-token": token
            },
            body: JSON.stringify({
              filename: file.name,
              mimeType: "application/octet-stream",
              fileBase64: fileBase64
            })
          });
        });
      }).then(function (res) {
        if (!res.ok) {
          return res.text().then(function (t) {
            throw new Error("HTTP " + res.status + ": " + t);
          });
        }
        return res.json();
      });
    },

    onDownloadRow: function (oEvent) {
      var row = oEvent.getSource().getBindingContext("releases").getObject();
      if (!row || !row.hasAsset) return;
      window.open("/api/sage/releases/" + encodeURIComponent(row.version) + "/download", "_blank");
    },

    onSetLatest: function (oEvent) {
      var self = this;
      var row = oEvent.getSource().getBindingContext("releases").getObject();
      this._withCsrf(function (token) {
        return fetch("/admin/SageReleases(" + row.ID + ")/AdminService.setAsLatest", {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "x-csrf-token": token
          },
          body: JSON.stringify({})
        });
      })
        .then(function (res) {
          if (!res.ok) throw new Error("HTTP " + res.status);
          MessageToast.show("v" + row.version + " set as Latest.");
          self._loadReleases();
        })
        .catch(function (err) {
          MessageBox.error("Failed to set latest: " + err.message);
        });
    },

    onDelete: function (oEvent) {
      var self = this;
      var row = oEvent.getSource().getBindingContext("releases").getObject();
      var bundle = this.getView().getModel("i18n").getResourceBundle();
      MessageBox.confirm(bundle.getText("confirmDelete", [row.version]), {
        onClose: function (sAction) {
          if (sAction !== MessageBox.Action.OK) return;
          self._withCsrf(function (token) {
            return odataBatch.batchWrite({
              fetchFn: fetch,
              service: "/admin/",
              url: "SageReleases(" + row.ID + ")",
              method: "DELETE",
              headers: { "x-csrf-token": token }
            });
          })
            .then(function (res) {
              if (res && res.ok === false) throw new Error("HTTP " + res.status);
              MessageToast.show("Deleted v" + row.version);
              self._loadReleases();
            })
            .catch(function (err) {
              MessageBox.error("Delete failed: " + err.message);
            });
        }
      });
    },

    _openDialog: function () {
      var self = this;
      if (!this._oDialog) {
        Fragment.load({
          id: this.getView().getId(),
          name: "sap.tutorials.admin.sageReleases.view.SageReleaseDialog",
          controller: this
        }).then(function (oDialog) {
          self._oDialog = oDialog;
          self.getView().addDependent(oDialog);
          oDialog.open();
        });
      } else {
        this._oDialog.open();
      }
    },

    _withCsrf: function (fnAfterToken) {
      return fetch("/admin/$metadata", {
        method: "HEAD",
        credentials: "include",
        headers: { "x-csrf-token": "fetch" }
      }).then(function (res) {
        return res.headers.get("x-csrf-token") || "";
      }).then(fnAfterToken);
    }
  });
});
