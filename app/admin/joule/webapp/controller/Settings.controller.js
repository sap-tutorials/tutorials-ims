sap.ui.define([
  "sap/ui/core/mvc/Controller",
  "sap/ui/model/json/JSONModel",
  "sap/m/MessageToast",
  "sap/m/MessageBox",
  "sap/tutorials/admin/shell/lib/odata-batch"
], function (Controller, JSONModel, MessageToast, MessageBox, odataBatch) {
  "use strict";
  return Controller.extend("sap.tutorials.admin.joule.controller.Settings", {
    onInit: function () {
      var oJSON = new JSONModel({
        enabled: false,
        deploymentId: "",
        modelName: "",
        reasoningModelName: "",
        batchModelName: "",
        temperature: null,
        maxTokens: null,
        maxRequestsPerUser: 100,
        bannerText: "",
        ragEnabled: false,
        embeddingModel: "",
        embeddingTopK: 5,
        embeddingMinScore: 0.25,
        // AI grading sibling flags. Default false to mirror the schema default
        // (db/schema.cds:519,523) — flipping these on starts AI Core token
        // consumption per learner submission. The help text under each switch
        // in the view makes the cost trade-off explicit.
        validateAnswerEnabled: false,
        codeCheckEnabled: false,
        // Grading context flag (#3090). Default false to mirror schema default
        // (db/schema.cds). When on, all three AI graders (validate-answer,
        // code-check, challenge-grade) read each tutorial's TutorialGradingContext
        // row to ground the LLM call with domain-specific context about what
        // correct answers look like. No extra token cost beyond what the active graders consume.
        gradingContextEnabled: false,
        // Issue #172 pilot master flag. Default false to mirror the schema
        // default (db/schema.cds:530). When off, the public /api/ChatConfig
        // singleton reports branchingEnabled=false and the Learning
        // Preferences island in /me/ shows the "Branching is currently
        // disabled platform-wide" info strip. Flipping on activates the
        // branch recommender, getBranchRecommendation Joule tool, and
        // mission alt-group rendering (see docs/authors/pilot-runbook.md).
        branchingEnabled: false,
        // Joule Memory (#3476). Master switch defaults false (ships dark).
        // Implicit capture platform kill-switch defaults true (still strictly
        // per-user opt-in via DeveloperMemorySettings.autoCaptureEnabled).
        memoryEnabled: false,
        memoryImplicitCaptureEnabled: true,
        maxMemoriesPerUser: 100,
        memoryTokenBudget: 800,
        // KG community peers (#1126). Default false to mirror the schema
        // default (db/schema.cds:667). Flipping on registers the
        // findCommunityPeers Joule tool; the budget caps the nightly
        // labeling job's per-day LLM calls (db/schema.cds:672).
        communityPeersEnabled: false,
        communityLabelLlmBudgetPerDay: 50,
        // Puzzle hint Joule tool. Default false to mirror the schema default
        // (db/schema.cds). When on, the puzzleHint tool is registered on
        // crossword puzzle pages so Joule can coach on cryptic clues without
        // revealing answers.
        puzzleHintEnabled: false,
        // Knowledge Graph Joule tool flags. These gate LLM-facing tool
        // registration in the chat orchestrator. Defaults mirror the schema
        // (db/schema.cds): kgPathBetweenEnabled OFF (#445), the other three ON
        // (cheap, cache-reused). kgPathBetweenEnabled had no UI toggle before —
        // it could only be flipped via a direct PATCH to /admin/ChatSettings.
        kgPathBetweenEnabled: false,
        kgSearchExpansionEnabled: true,
        searchKgRerankEnabled: true,
        kgRelatedContentEnabled: true,
        // A2A (Agent-to-Agent) endpoint config (#1220). a2aEnabled defaults
        // true to mirror the schema default (db/schema.cds). When enabled, the
        // Agent Card endpoint at /.well-known/agent-card.json is advertised and
        // a2aPublicBaseUrl overrides the auto-detected platform host.
        a2aEnabled: true,
        a2aPublicBaseUrl: "",
        a2aTokenUrl: "",
        // ANS master switch (#1468). Default false to mirror the schema default
        // (db/schema.cds:755). When on, SAP Alert Notification push alerts fire
        // for publish-rejects, scheduled-job failures, and rebuild-dispatch
        // failures (resolved via srv/lib/runtime-config/alert-settings.js).
        alertsEnabled: false
      });
      this.getView().setModel(oJSON, "settings");
      this._initModelChoices();
      this._loadAvailableModels();
      this._loadSettings();
      this._refreshStats();
    },

    _defaultChatModels: function () {
      return [
        { id: "gpt-6.1-terra", label: "OpenAI GPT-6.1 Terra ($1/$5 · Fast & Recommended)" },
        { id: "gpt-6.1-sol", label: "OpenAI GPT-6.1 Sol ($2/$10 · High Reasoning)" },
        { id: "gpt-6-luna", label: "OpenAI GPT-6 Luna ($0.10/$0.50 · Ultra-Fast Batch)" },
        { id: "gpt-6-astra", label: "OpenAI GPT-6 Astra ($10/$50 · Deepest Reasoning)" },
        { id: "gemini-4-hydrogen", label: "Google Gemini 4 Hydrogen ($1.50/$7.50 · Fast)" },
        { id: "gemini-4-neon", label: "Google Gemini 4 Neon ($3/$15 · Balanced)" },
        { id: "gemini-4-carbon", label: "Google Gemini 4 Carbon ($4/$20 · Heavy Reasoning)" },
        { id: "gemini-4-argon", label: "Google Gemini 4 Argon ($3/$15 · Preview)" },
        { id: "gemini-3.8-flash", label: "Google Gemini 3.8 Flash ($0.75/$3.75 · Fast)" },
        { id: "anthropic--claude-4.6-sonnet", label: "Anthropic Claude 4.6 Sonnet ($3/$15)" },
        { id: "anthropic--claude-4.5-haiku", label: "Anthropic Claude 4.5 Haiku ($1/$5 · Fast)" },
        { id: "anthropic--claude-4.8-opus", label: "Anthropic Claude 4.8 Opus ($5/$25 · Heavy)" },
        { id: "gpt-5.6-terra", label: "OpenAI GPT-5.6 Terra ($2/$12)" },
        { id: "gpt-5.6-sol", label: "OpenAI GPT-5.6 Sol ($5/$30)" },
        { id: "gpt-5.6-luna", label: "OpenAI GPT-5.6 Luna ($0.20/$1.20 · Batch)" },
        { id: "gpt-5.5", label: "OpenAI GPT-5.5 ($5/$30)" },
        { id: "gpt-5.4", label: "OpenAI GPT-5.4 ($2.50/$15)" },
        { id: "gpt-5", label: "OpenAI GPT-5 ($1.25/$10)" },
        { id: "gpt-5-mini", label: "OpenAI GPT-5 Mini ($0.25/$2 · Batch)" },
        { id: "gpt-5-nano", label: "OpenAI GPT-5 Nano ($0.05/$0.40 · Batch)" },
        { id: "gpt-4.1", label: "OpenAI GPT-4.1 ($2/$8)" },
        { id: "gpt-4.1-mini", label: "OpenAI GPT-4.1 Mini ($0.40/$1.60 · Batch)" },
        { id: "gpt-4o", label: "OpenAI GPT-4o ($2.50/$10)" },
        { id: "mistralai--mistral-medium", label: "Mistral Medium 3.5 ($1/$5)" },
        { id: "mistralai--mistral-small", label: "Mistral Small 4 ($0.15/$0.50 · Batch)" },
        { id: "amazon--nova-pro", label: "Amazon Nova Pro ($0.80/$3.20)" },
        { id: "amazon--nova-lite", label: "Amazon Nova Lite ($0.06/$0.24 · Batch)" },
        { id: "cohere--command-a-reasoning", label: "Cohere Command A Reasoning ($1/$8)" },
        { id: "sonar-pro", label: "Perplexity Sonar Pro ($3/$15)" },
        { id: "sonar", label: "Perplexity Sonar ($1/$1)" }
      ];
    },

    _defaultEmbeddingModels: function () {
      return [
        { id: "text-embedding-3-small", label: "OpenAI Text Embedding 3 Small (1536-dim · Default)" },
        { id: "text-embedding-3-large", label: "OpenAI Text Embedding 3 Large" },
        { id: "gemini-embedding", label: "Google Gemini Embedding" },
        { id: "gemini-embedding-2", label: "Google Gemini Embedding 2" },
        { id: "nvidia--llama-nemotron-embed-1b", label: "NVIDIA Llama Nemotron Embed 1b V2" },
        { id: "nvidia--llama-3.2-nv-embedqa-1b", label: "NVIDIA Llama 3.2 EmbedQA 1b" },
        { id: "amazon--titan-embed-text", label: "Amazon Titan Embed Text" }
      ];
    },

    _buildModelPayload: function (chatModels, embeddingModels, defaultModel, defaultEmbeddingModel) {
      var defChat = defaultModel || "gpt-6.1-terra";
      var defEmbed = defaultEmbeddingModel || "text-embedding-3-small";
      var chatList = Array.isArray(chatModels) && chatModels.length ? chatModels : this._defaultChatModels();
      var embedList = Array.isArray(embeddingModels) && embeddingModels.length ? embeddingModels : this._defaultEmbeddingModels();
      return {
        defaultModel: defChat,
        defaultEmbeddingModel: defEmbed,
        chatChoices: [{ id: "", label: "Server Default (" + defChat + ")" }].concat(chatList),
        overrideChatChoices: [{ id: "", label: "Inherit Primary Chat Model (default)" }].concat(chatList),
        embeddingChoices: [{ id: "", label: "Server Default (" + defEmbed + ")" }].concat(embedList)
      };
    },

    _initModelChoices: function () {
      var oModels = new JSONModel(this._buildModelPayload(null, null, "gpt-6.1-terra", "text-embedding-3-small"));
      this.getView().setModel(oModels, "models");
    },

    _loadAvailableModels: function () {
      var self = this;
      fetch("/admin/ChatSettings/AdminService.availableModels()", {
        credentials: "include",
        headers: { "Accept": "application/json" }
      })
        .then(function (res) {
          if (!res.ok) { return null; }
          return res.json();
        })
        .then(function (payload) {
          if (!payload) { return; }
          var data = payload && payload.value ? payload.value : payload;
          var oModels = self.getView().getModel("models");
          if (oModels && data) {
            oModels.setData(self._buildModelPayload(
              data.chatModels,
              data.embeddingModels,
              data.defaultModel,
              data.defaultEmbeddingModel
            ));
          }
        })
        .catch(function () {
          // non-critical — fallback list initialized in _initModelChoices remains active
        });
    },

    onAfterRendering: function () {
      // Browser password/email-fill plugins race the async settings load and
      // overwrite empty inputs before setData() lands. Disable autofill on
      // every native <input> in the form.
      var $root = this.getView().$();
      if ($root && $root.length) {
        $root.find("input").attr("autocomplete", "off")
          .attr("name", function (i) { return "joule-cfg-" + i; });
      }
    },

    _loadSettings: function () {
      var oModel = this.getView().getModel("settings");
      fetch("/admin/ChatSettings", {
        credentials: "include",
        headers: { "Accept": "application/json" }
      })
        .then(function (res) {
          if (!res.ok) { throw new Error("HTTP " + res.status); }
          return res.json();
        })
        .then(function (data) {
          oModel.setData({
            enabled: !!data.enabled,
            deploymentId: data.deploymentId || "",
            modelName: data.modelName || "",
            reasoningModelName: data.reasoningModelName || "",
            batchModelName: data.batchModelName || "",
            temperature: data.temperature != null ? data.temperature : null,
            maxTokens: data.maxTokens != null ? data.maxTokens : null,
            maxRequestsPerUser: data.maxRequestsPerUser || 100,
            bannerText: data.bannerText || "",
            ragEnabled: !!data.ragEnabled,
            embeddingModel: data.embeddingModel || "",
            embeddingTopK: data.embeddingTopK != null ? data.embeddingTopK : 5,
            embeddingMinScore: data.embeddingMinScore != null ? data.embeddingMinScore : 0.25,
            validateAnswerEnabled: !!data.validateAnswerEnabled,
            codeCheckEnabled: !!data.codeCheckEnabled,
            gradingContextEnabled: !!data.gradingContextEnabled,
            branchingEnabled: !!data.branchingEnabled,
            memoryEnabled: !!data.memoryEnabled,
            memoryImplicitCaptureEnabled: data.memoryImplicitCaptureEnabled ?? true,
            maxMemoriesPerUser: data.maxMemoriesPerUser != null ? Number(data.maxMemoriesPerUser) : 100,
            memoryTokenBudget: data.memoryTokenBudget != null ? Number(data.memoryTokenBudget) : 800,
            communityPeersEnabled: !!data.communityPeersEnabled,
            communityLabelLlmBudgetPerDay: data.communityLabelLlmBudgetPerDay != null ? data.communityLabelLlmBudgetPerDay : 50,
            puzzleHintEnabled: !!data.puzzleHintEnabled,
            // KG tool flags. Defaults-when-null mirror the schema: kgPathBetween
            // OFF, the other three ON (use ?? so an absent field renders ON, not OFF).
            kgPathBetweenEnabled: !!data.kgPathBetweenEnabled,
            kgSearchExpansionEnabled: data.kgSearchExpansionEnabled ?? true,
            searchKgRerankEnabled: data.searchKgRerankEnabled ?? true,
            // #1171 community-overlap search-rank weight. Null/undefined → 0 (OFF).
            communityRankWeight: data.communityRankWeight != null ? Number(data.communityRankWeight) : 0,
            kgRelatedContentEnabled: data.kgRelatedContentEnabled ?? true,
            a2aEnabled: data.a2aEnabled ?? true,
            a2aPublicBaseUrl: data.a2aPublicBaseUrl || "",
            a2aTokenUrl: data.a2aTokenUrl || "",
            alertsEnabled: !!data.alertsEnabled
          });
        })
        .catch(function (err) {
          MessageToast.show("Failed to load settings: " + err.message);
        });
    },

    onReload: function () {
      this._loadSettings();
    },

    onSave: function () {
      var self = this;
      var data = this.getView().getModel("settings").getData();
      var temp = data.temperature === "" || data.temperature == null ? null : Number(data.temperature);
      var tokens = data.maxTokens === "" || data.maxTokens == null ? null : parseInt(data.maxTokens, 10);
      var body = {
        enabled: !!data.enabled,
        deploymentId: data.deploymentId || "",
        modelName: data.modelName || null,
        reasoningModelName: data.reasoningModelName || null,
        batchModelName: data.batchModelName || null,
        temperature: temp,
        maxTokens: tokens,
        maxRequestsPerUser: parseInt(data.maxRequestsPerUser, 10) || 100,
        bannerText: data.bannerText || "",
        ragEnabled: !!data.ragEnabled,
        embeddingModel: data.embeddingModel || null,
        embeddingTopK: parseInt(data.embeddingTopK, 10) || 5,
        embeddingMinScore: data.embeddingMinScore === "" || data.embeddingMinScore == null ? null : Number(data.embeddingMinScore),
        validateAnswerEnabled: !!data.validateAnswerEnabled,
        codeCheckEnabled: !!data.codeCheckEnabled,
        gradingContextEnabled: !!data.gradingContextEnabled,
        branchingEnabled: !!data.branchingEnabled,
        memoryEnabled: !!data.memoryEnabled,
        memoryImplicitCaptureEnabled: !!data.memoryImplicitCaptureEnabled,
        maxMemoriesPerUser: (function () {
          var v = parseInt(data.maxMemoriesPerUser, 10);
          if (!isFinite(v)) { return 100; }
          return Math.min(Math.max(v, 10), 250);
        })(),
        memoryTokenBudget: (function () {
          var v = parseInt(data.memoryTokenBudget, 10);
          if (!isFinite(v)) { return 800; }
          return Math.min(Math.max(v, 200), 2000);
        })(),
        communityPeersEnabled: !!data.communityPeersEnabled,
        communityLabelLlmBudgetPerDay: parseInt(data.communityLabelLlmBudgetPerDay, 10) || 50,
        puzzleHintEnabled: !!data.puzzleHintEnabled,
        kgPathBetweenEnabled: !!data.kgPathBetweenEnabled,
        kgSearchExpansionEnabled: !!data.kgSearchExpansionEnabled,
        searchKgRerankEnabled: !!data.searchKgRerankEnabled,
        // #1171: clamp to [0,5]; blank/NaN → 0 (OFF).
        communityRankWeight: (function () {
          var w = Number(data.communityRankWeight);
          if (!isFinite(w) || w < 0) { return 0; }
          return w > 5 ? 5 : w;
        })(),
        kgRelatedContentEnabled: !!data.kgRelatedContentEnabled,
        a2aEnabled: !!data.a2aEnabled,
        a2aPublicBaseUrl: data.a2aPublicBaseUrl || "",
        a2aTokenUrl: data.a2aTokenUrl || "",
        alertsEnabled: !!data.alertsEnabled
      };

      fetch("/admin/$metadata", {
        method: "HEAD",
        credentials: "include",
        headers: { "x-csrf-token": "fetch" }
      })
        .then(function (res) {
          return res.headers.get("x-csrf-token") || "";
        })
        .then(function (token) {
          // PATCH via $batch (POST) — a bare PATCH 501s at the Akamai edge on PROD.
          return odataBatch.batchWrite({
            fetchFn: fetch,
            service: "/admin/",
            url: "ChatSettings",
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              "Accept": "application/json",
              "x-csrf-token": token
            },
            body: body
          });
        })
        .then(function (res) {
          if (!res.ok) { throw new Error("HTTP " + res.status); }
          MessageToast.show("Saved");
          self._refreshStats();
        })
        .catch(function (err) {
          MessageBox.error("Save failed: " + err.message);
        });
    },

    onSeedEmbeddings: function () {
      var self = this;
      fetch("/admin/$metadata", {
        method: "HEAD",
        credentials: "include",
        headers: { "x-csrf-token": "fetch" }
      })
        .then(function (res) {
          return res.headers.get("x-csrf-token") || "";
        })
        .then(function (token) {
          return fetch("/admin/ChatSettings/AdminService.seedEmbeddings", {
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
          if (!res.ok) {
            return res.text().then(function (txt) {
              throw new Error(txt || "HTTP " + res.status);
            });
          }
          var bundle = self.getView().getModel("i18n").getResourceBundle();
          MessageToast.show(bundle.getText("seedRunning"));
          self._refreshStats();
        })
        .catch(function (err) {
          MessageBox.error("Seed failed: " + err.message);
        });
    },

    // Issue #943: mirrors onSeedEmbeddings but targets Concepts.embedding
    // (KG concept-level embeddings) rather than TutorialEmbedding. The
    // backend action runs synchronously and returns { processed, failed,
    // latencyMs } — surfaced as a toast on completion.
    onSeedConceptEmbeddings: function () {
      var self = this;
      var bundle = self.getView().getModel("i18n").getResourceBundle();
      MessageToast.show(bundle.getText("seedConceptRunning"));
      fetch("/admin/$metadata", {
        method: "HEAD",
        credentials: "include",
        headers: { "x-csrf-token": "fetch" }
      })
        .then(function (res) {
          return res.headers.get("x-csrf-token") || "";
        })
        .then(function (token) {
          return fetch("/admin/ChatSettings/AdminService.seedConceptEmbeddings", {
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
          if (!res.ok) {
            return res.text().then(function (txt) {
              throw new Error(txt || "HTTP " + res.status);
            });
          }
          return res.json();
        })
        .then(function (payload) {
          // OData wraps action results in { value: {...} } or returns the flat
          // object depending on protocol version. Accept both shapes.
          var summary = payload && payload.value ? payload.value : payload;
          var processed = summary && summary.processed != null ? summary.processed : 0;
          var failed = summary && summary.failed != null ? summary.failed : 0;
          var latencyMs = summary && summary.latencyMs != null ? summary.latencyMs : 0;
          MessageToast.show(bundle.getText("seedConceptSummary", [processed, failed, latencyMs]));
        })
        .catch(function (err) {
          MessageBox.error("Concept seed failed: " + err.message);
        });
    },

    // #1469: fire an on-demand end-to-end ANS test alert via the bound
    // AdminService.sendTestAlert action, and report the outcome. Mirrors
    // onSeedConceptEmbeddings' CSRF-fetch → POST → parse shape.
    onSendTestAlert: function () {
      fetch("/admin/$metadata", {
        method: "HEAD",
        credentials: "include",
        headers: { "x-csrf-token": "fetch" }
      })
        .then(function (res) {
          return res.headers.get("x-csrf-token") || "";
        })
        .then(function (token) {
          return fetch("/admin/ChatSettings/AdminService.sendTestAlert", {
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
          if (!res.ok) {
            return res.text().then(function (txt) {
              throw new Error(txt || "HTTP " + res.status);
            });
          }
          return res.json();
        })
        .then(function (payload) {
          // OData wraps action results in { value: {...} } on some protocol
          // versions and returns the flat object on others. Accept both.
          var r = payload && payload.value ? payload.value : payload;
          var outcome = r && r.outcome ? r.outcome : "error";
          if (outcome === "delivered") {
            MessageToast.show("Test alert sent (eventType AlertingTest). Check the devrel-oncall inbox.");
          } else if (outcome === "disabled") {
            MessageBox.warning("Alerting is disabled — enable ANS push alerts above, click Save, then retry.");
          } else {
            MessageBox.error("Test alert failed: " + ((r && r.reason) || "unknown error"));
          }
        })
        .catch(function (err) {
          MessageBox.error("Test alert failed: " + err.message);
        });
    },

    _refreshStats: function () {
      var self = this;
      fetch("/admin/embeddings/stats", {
        credentials: "include",
        headers: { "Accept": "application/json" }
      })
        .then(function (res) {
          if (!res.ok) { return null; }
          return res.json();
        })
        .then(function (stats) {
          if (!stats) { return; }
          var bundle = self.getView().getModel("i18n").getResourceBundle();
          stats.slugsDisplay = bundle.getText("ragStatsSlugs", [stats.slugsWithEmbeddings != null ? stats.slugsWithEmbeddings : 0, stats.slugs != null ? stats.slugs : 0]);
          stats.stepsDisplay = bundle.getText("ragStatsSteps", [stats.embeddedSteps != null ? stats.embeddedSteps : 0, stats.totalSteps != null ? stats.totalSteps : 0]);
          stats.lastRunDisplay = stats.lastRun
            ? bundle.getText("ragStatsLastRun", [new Date(stats.lastRun.startedAt).toLocaleString(), stats.lastRun.status])
            : "";
          self.getView().setModel(new JSONModel(stats), "stats");
        })
        .catch(function () {
          // stats are non-critical; don't disrupt the page
        });
    }
  });
});
