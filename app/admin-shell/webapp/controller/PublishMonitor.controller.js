sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "sap/ui/model/json/JSONModel"
], function (Controller, JSONModel) {
  "use strict";

  var DEFAULT_IDLE_POLL_MS = 30000;
  var DEFAULT_ACTIVE_POLL_MS = 3000;

  function odataQuote(s) {
    return "'" + encodeURIComponent(String(s || "").replace(/'/g, "''")) + "'";
  }

  function isSafeHttpsUrl(raw) {
    if (typeof raw !== "string" || !raw) return false;
    try {
      return new URL(raw).protocol === "https:";
    } catch (_e) {
      return false;
    }
  }

  function formatDuration(ms) {
    if (ms == null || !isFinite(ms)) return "—";
    var totalSec = Math.max(0, Math.round(ms / 1000));
    var min = Math.floor(totalSec / 60);
    var sec = totalSec % 60;
    if (min === 0) return sec + "s";
    return min + "m " + (sec < 10 ? "0" : "") + sec + "s";
  }

  function formatTimeShort(iso) {
    if (!iso) return "—";
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return "—";
      return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    } catch (_e) {
      return "—";
    }
  }

  function formatDateTime(iso) {
    if (!iso) return "—";
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return "—";
      var now = new Date();
      var sameDay = d.toDateString() === now.toDateString();
      if (sameDay) {
        return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      }
      return d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " +
        d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch (_e) {
      return "—";
    }
  }

  function channelPresentation(ch) {
    var c = String(ch || "prod").toLowerCase();
    if (c === "qa") return { label: "QA", state: "Warning", btn: "Open QA", section: "QA Preview Links:" };
    if (c === "dev") return { label: "DEV", state: "Success", btn: "Open DEV", section: "DEV Preview Links:" };
    return { label: "PROD", state: "Information", btn: "Open Live", section: "Production Links:" };
  }

  function statusPresentation(status, isStale) {
    var s = String(status || "RUNNING").toUpperCase();
    if (s === "SUCCESS") {
      return { label: "Ready", state: "Success", icon: "sap-icon://sys-enter-2", progressState: "Success", strip: "Success" };
    }
    if (s === "PARTIAL") {
      return { label: "Partial", state: "Warning", icon: "sap-icon://alert", progressState: "Warning", strip: "Warning" };
    }
    if (s === "FAILED") {
      return { label: "Failed", state: "Error", icon: "sap-icon://error", progressState: "Error", strip: "Error" };
    }
    if (s === "CANCELLED") {
      return { label: "Cancelled", state: "None", icon: "sap-icon://sys-cancel", progressState: "None", strip: "Warning" };
    }
    if (isStale) {
      return { label: "Stale", state: "Warning", icon: "sap-icon://lateness", progressState: "Warning", strip: "Warning" };
    }
    if (s === "QUEUED") {
      return { label: "Queued", state: "Information", icon: "sap-icon://pending", progressState: "Information", strip: "Information" };
    }
    return { label: "Building", state: "Information", icon: "sap-icon://synchronize", progressState: "Information", strip: "Information" };
  }

  function levelState(level) {
    var l = String(level || "INFO").toUpperCase();
    if (l === "ERROR") return "Error";
    if (l === "WARN") return "Warning";
    return "None";
  }

  function decorateRun(r) {
    var ch = channelPresentation(r.channel);
    var st = statusPresentation(r.status, r.isStale);
    var slugs = Array.isArray(r.slugs) ? r.slugs : [];
    var previewUrls = Array.isArray(r.previewUrls) ? r.previewUrls : [];
    var slugsDisplay;
    if (slugs.length === 0) {
      slugsDisplay = r.mode === "catalog-only" ? "Catalog / Homepage" : "Full catalog";
    } else if (slugs.length <= 2) {
      slugsDisplay = slugs.join(", ");
    } else {
      slugsDisplay = slugs.slice(0, 2).join(", ") + " +" + (slugs.length - 2) + " more";
    }

    var pct = Number(r.progressPct || 0);
    return Object.assign({}, r, {
      channelLabel: ch.label,
      channelState: ch.state,
      previewButtonText: ch.btn,
      previewSectionLabel: ch.section,
      statusLabel: st.label,
      statusState: st.state,
      statusIcon: st.icon,
      progressState: st.progressState,
      readinessStripType: st.strip,
      progressDisplay: pct + "%",
      slugsDisplay: slugsDisplay,
      prLabel: r.prNumber ? ("PR #" + r.prNumber) : "",
      actorDisplay: r.actor || r.initiator || "CI",
      modeDisplay: (r.mode || "full") + (r.triggerSource ? (" · " + r.triggerSource) : ""),
      startedAtDisplay: formatDateTime(r.startedAt),
      durationDisplay: formatDuration(r.durationMs),
      errorBadge: r.errorCount > 0 ? (r.errorCount + " error" + (r.errorCount === 1 ? "" : "s")) : "",
      primaryPreviewUrl: previewUrls.length > 0 ? previewUrls[0].url : "",
      headerTitle: "Run #" + (r.githubRunNumber || r.githubRunId) + " — " + slugsDisplay
    });
  }

  function decorateLogs(logs) {
    return (Array.isArray(logs) ? logs : []).map(function (l) {
      return Object.assign({}, l, {
        timeDisplay: formatTimeShort(l.timestamp),
        levelState: levelState(l.level),
        slugDisplay: l.slug || "—"
      });
    });
  }

  return Controller.extend("sap.tutorials.admin.shell.controller.PublishMonitor", {

    onInit: function () {
      this._pollTimer = null;
      this._searchDebounce = null;
      this._pollMs = DEFAULT_IDLE_POLL_MS;
      this._active = false;
      this._selectedRunId = null;
      this._runsReqSeq = 0;
      this._detailReqSeq = 0;

      this._model = new JSONModel({
        loading: false,
        detailLoading: false,
        loadError: "",
        autoRefresh: true,
        pollStatusText: "Connecting…",
        pollStatusState: "None",
        pollStatusIcon: "sap-icon://synchronize",
        activeCount: 0,
        myActiveCount: 0,
        activeSubtext: "No active builds",
        succeeded24h: 0,
        failed24h: 0,
        lastRefreshedDisplay: "—",
        scopeSummary: "Showing all content rebuilds",
        filters: {
          scope: "all",
          channel: "all",
          status: "all",
          search: ""
        },
        runs: [],
        hasSelectedRun: false,
        selectedRun: { previewUrls: [] },
        detailLogs: [],
        filteredDetailLogs: [],
        detailLogFilter: "all",
        detailErrorTabLabel: "Errors & Warnings (0)",
        detailAllTabLabel: "All Events (0)",
        detailLogsEmptyText: "No log entries recorded yet."
      });
      this.getView().setModel(this._model);

      this._onVisibilityChange = this._handleVisibilityChange.bind(this);
      document.addEventListener("visibilitychange", this._onVisibilityChange);

      var oRouter = this.getOwnerComponent().getRouter();
      oRouter.attachRouteMatched(this._onAnyRouteMatched, this);
    },

    onExit: function () {
      this._active = false;
      this._clearPollTimer();
      if (this._searchDebounce) {
        clearTimeout(this._searchDebounce);
        this._searchDebounce = null;
      }
      if (this._onVisibilityChange) {
        document.removeEventListener("visibilitychange", this._onVisibilityChange);
      }
      var oComp = this.getOwnerComponent();
      if (oComp && oComp.getRouter) {
        oComp.getRouter().detachRouteMatched(this._onAnyRouteMatched, this);
      }
    },

    _serviceBase: function () {
      var tp = window.__tutorialPlatform;
      if (tp && typeof tp.getServicePath === "function") {
        var mapped = tp.getServicePath("publishMonitor");
        if (mapped) return mapped.replace(/\/+$/, "");
      }
      if (tp && tp.userRole === "author") return "/author";
      return "/admin";
    },

    _onAnyRouteMatched: function (oEvent) {
      var routeName = oEvent.getParameter("name");
      if (routeName === "publishMonitor") {
        this._active = true;
        this._refreshRuns(true);
      } else {
        this._active = false;
        this._clearPollTimer();
      }
    },

    _handleVisibilityChange: function () {
      if (!this._active) return;
      if (document.hidden) {
        this._clearPollTimer();
      } else if (this._model.getProperty("/autoRefresh")) {
        this._refreshRuns(false);
      }
    },

    _clearPollTimer: function () {
      if (this._pollTimer) {
        clearTimeout(this._pollTimer);
        this._pollTimer = null;
      }
    },

    _scheduleNextPoll: function () {
      this._clearPollTimer();
      if (!this._active || document.hidden || !this._model.getProperty("/autoRefresh")) {
        this._updatePollStatusBadge();
        return;
      }
      var self = this;
      this._pollTimer = setTimeout(function () {
        self._refreshRuns(false);
      }, this._pollMs);
      this._updatePollStatusBadge();
    },

    _updatePollStatusBadge: function () {
      var auto = this._model.getProperty("/autoRefresh");
      if (!auto) {
        this._model.setProperty("/pollStatusText", "Paused");
        this._model.setProperty("/pollStatusState", "Warning");
        this._model.setProperty("/pollStatusIcon", "sap-icon://media-pause");
        return;
      }
      var sec = Math.round(this._pollMs / 1000);
      var isFast = this._pollMs <= DEFAULT_ACTIVE_POLL_MS;
      this._model.setProperty("/pollStatusText", (isFast ? "Live · every " : "Idle · every ") + sec + "s");
      this._model.setProperty("/pollStatusState", isFast ? "Information" : "Success");
      this._model.setProperty("/pollStatusIcon", isFast ? "sap-icon://synchronize" : "sap-icon://status-positive");
    },

    onToggleAutoRefresh: function () {
      if (this._model.getProperty("/autoRefresh")) {
        this._refreshRuns(false);
      } else {
        this._clearPollTimer();
        this._updatePollStatusBadge();
      }
    },

    onManualRefresh: function () {
      this._refreshRuns(true);
    },

    onFilterChange: function () {
      this._refreshRuns(true);
    },

    onSearchLiveChange: function (oEvent) {
      var val = oEvent.getParameter("newValue") || "";
      this._model.setProperty("/filters/search", val);
      if (this._searchDebounce) clearTimeout(this._searchDebounce);
      var self = this;
      this._searchDebounce = setTimeout(function () {
        self._refreshRuns(false);
      }, 280);
    },

    _refreshRuns: function (showBusy) {
      var self = this;
      var seq = ++this._runsReqSeq;
      if (showBusy) {
        this._model.setProperty("/loading", true);
      }
      var f = this._model.getProperty("/filters");
      var base = this._serviceBase();
      var url = base + "/getPublishMonitorRuns(" +
        "scope=" + odataQuote(f.scope || "all") + "," +
        "channel=" + odataQuote(f.channel || "all") + "," +
        "status=" + odataQuote(f.status || "all") + "," +
        "search=" + odataQuote(f.search || "") + "," +
        "slug=" + odataQuote("") + "," +
        "limit=50)";

      fetch(url, {
        credentials: "include",
        headers: { Accept: "application/json" }
      }).then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      }).then(function (data) {
        if (seq !== self._runsReqSeq) return;
        var runs = (data.runs || []).map(decorateRun);
        self._model.setProperty("/runs", runs);
        self._model.setProperty("/activeCount", data.activeCount || 0);
        self._model.setProperty("/myActiveCount", data.myActiveCount || 0);
        self._model.setProperty("/activeSubtext",
          (data.activeCount || 0) > 0
            ? ((data.myActiveCount || 0) + " matching your tutorials / PRs")
            : "No active builds");
        self._model.setProperty("/succeeded24h", data.succeeded24h || 0);
        self._model.setProperty("/failed24h", data.failed24h || 0);
        self._model.setProperty("/lastRefreshedDisplay", formatTimeShort(data.serverTime || new Date().toISOString()));
        self._model.setProperty("/scopeSummary",
          f.scope === "mine"
            ? ("My Jobs (" + runs.length + " shown)")
            : ("All Rebuilds (" + runs.length + " shown)"));
        self._model.setProperty("/loadError", "");
        self._pollMs = Number(data.pollIntervalMs) || ((data.activeCount || 0) > 0 ? DEFAULT_ACTIVE_POLL_MS : DEFAULT_IDLE_POLL_MS);

        if (self._selectedRunId) {
          var selected = runs.find(function (x) { return x.ID === self._selectedRunId; });
          var curStatus = (selected && selected.status) || self._model.getProperty("/selectedRun/status");
          if (curStatus === "RUNNING" || curStatus === "QUEUED" || !curStatus) {
            self._loadRunDetail(self._selectedRunId, false);
          }
        }
      }).catch(function (err) {
        if (seq !== self._runsReqSeq) return;
        self._model.setProperty("/loadError", "Unable to load publish monitor data: " + (err && err.message ? err.message : err));
      }).finally(function () {
        if (seq !== self._runsReqSeq) return;
        self._model.setProperty("/loading", false);
        self._scheduleNextPoll();
      });
    },

    onSelectRun: function (oEvent) {
      var item = oEvent.getParameter("listItem");
      this._openItemDetail(item);
    },

    onPressRunItem: function (oEvent) {
      this._openItemDetail(oEvent.getSource());
    },

    _openItemDetail: function (oItem) {
      if (!oItem) return;
      var ctx = oItem.getBindingContext();
      if (!ctx) return;
      var run = ctx.getObject();
      if (!run || !run.ID) return;
      this._selectedRunId = run.ID;
      this._model.setProperty("/hasSelectedRun", true);
      this._model.setProperty("/selectedRun", run);
      this._model.setProperty("/detailLogFilter", (run.errorCount || 0) > 0 ? "errors" : "all");
      this._loadRunDetail(run.ID, true);
    },

    _loadRunDetail: function (runId, showBusy) {
      var self = this;
      var seq = ++this._detailReqSeq;
      if (showBusy) {
        this._model.setProperty("/detailLoading", true);
      }
      var base = this._serviceBase();
      var url = base + "/getPublishMonitorRunDetail(runId=" + odataQuote(runId) + ")";

      fetch(url, {
        credentials: "include",
        headers: { Accept: "application/json" }
      }).then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      }).then(function (detail) {
        if (seq !== self._detailReqSeq || self._selectedRunId !== runId) return;
        var decorated = decorateRun(detail);
        var logs = decorateLogs(detail.logs);
        self._model.setProperty("/selectedRun", decorated);
        self._model.setProperty("/detailLogs", logs);
        self._applyDetailLogFilter();
      }).catch(function () {
        // Keep existing detail on transient poll error.
      }).finally(function () {
        if (seq !== self._detailReqSeq) return;
        self._model.setProperty("/detailLoading", false);
      });
    },

    onDetailLogFilterChange: function () {
      this._applyDetailLogFilter();
    },

    _applyDetailLogFilter: function () {
      var allLogs = this._model.getProperty("/detailLogs") || [];
      var errLogs = allLogs.filter(function (l) { return l.level === "ERROR" || l.level === "WARN"; });
      var filter = this._model.getProperty("/detailLogFilter") || "all";
      var shown = filter === "errors" ? errLogs : allLogs;

      this._model.setProperty("/detailErrorTabLabel", "Errors & Warnings (" + errLogs.length + ")");
      this._model.setProperty("/detailAllTabLabel", "All Events (" + allLogs.length + ")");
      this._model.setProperty("/filteredDetailLogs", shown);
      this._model.setProperty("/detailLogsEmptyText",
        filter === "errors"
          ? "No errors or warnings recorded for this run."
          : "No log events recorded yet.");
    },

    onCloseDetail: function () {
      this._selectedRunId = null;
      this._model.setProperty("/hasSelectedRun", false);
      var oTable = this.byId("publishRunsTable");
      if (oTable) oTable.removeSelections(true);
    },

    onOpenPrimaryPreview: function (oEvent) {
      var ctx = oEvent.getSource().getBindingContext();
      var run = ctx && ctx.getObject();
      if (run && isSafeHttpsUrl(run.primaryPreviewUrl)) {
        window.open(run.primaryPreviewUrl, "_blank", "noopener,noreferrer");
      }
    },

    onOpenGithubRun: function (oEvent) {
      var ctx = oEvent.getSource().getBindingContext();
      var run = ctx && ctx.getObject();
      if (run && isSafeHttpsUrl(run.githubRunUrl)) {
        window.open(run.githubRunUrl, "_blank", "noopener,noreferrer");
      }
    }
  });
});
