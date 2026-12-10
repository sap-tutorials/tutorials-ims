---
title: "Extend with AI"
description: "Build AI features on SAP Business AI Platform: Joule Studio agents, Intent-Based Development, AI Core, and RAG patterns."
type: "verb"
layout: "list"
verbKey: "AI"
sitemap:
  priority: 0.9
  changefreq: "weekly"
---

## Featured: Building AI Agents with Joule Studio

**[Joule Studio](https://help.sap.com/docs/joule-studio)** is SAP's AI-native development environment for building agents, agent extensions, MCP servers, applications, and workflows on **SAP Business AI Platform**. Start with the **[Joule Studio: Creating AI Agents Best Practice](https://btp-ai-bp.docs.sap/docs/technical-view/agentic-ai/concepts/joule-studio-ai-agents)** for the complete architecture, governance checklist, and implementation walkthrough.

### Intent-Based Development (IBD) in Six Phases

Joule Studio uses **Intent-Based Development (IBD)** to turn a plain-language business intent into a working **Python-based AI Agent** running as an **Agent2Agent (A2A)** server on the SAP-managed Joule Studio runtime and registered automatically in **Joule Work**:

1. **01 Intent** — Describe the expected business outcome (use the **[AI4U Ideation Agent](https://ai4u-website.cfapps.eu10-004.hana.ondemand.com/ideation-agent)** to refine problem statements first); Joule Studio asks clarifying questions in **Guided mode**.
2. **02 Requirements** — Generates a **Product Requirements Document (PRD)** grounded in **SAP Knowledge Graph** and **SAP Domain Models** with testable acceptance criteria.
3. **03 Specification** — Translates the PRD into a technical blueprint and tool inventory grounded in your landscape via **SAP LeanIX**.
4. **04 Solution** — Generates the Python agent code, Agent Card, and **MCP server** integrations (routed at runtime through **Agent Gateway**).
5. **05 Testing** — Generates unit tests and **AI evals** mapped to the PRD acceptance criteria.
6. **06 Deployment** — One-click deployment to the SAP-managed runtime (`jl solution deploy`), governed via **SAP AI Agent Hub** and monitored in **SAP Cloud ALM**.

### Two Design-Time Surfaces (+ Hybrid)

Both surfaces produce the exact same solution artifact, so teams can match the workflow to their role or combine both via Git:

- **Browser Flow (in Joule Work Web Client)** — Zero local setup required. Ideal for business process experts defining the intent and reviewing the PRD, or for rapid prototyping in live preview.
- **Local / Pro-Code Flow (`@sap/joule-studio-cli`)** — Install the **[Joule Studio CLI (`jl`)](https://www.npmjs.com/package/@sap/joule-studio-cli)** (Node.js 24+) and initialize a project for **OpenCode** (`jl init opencode`) or **Claude Code** (`jl init claude`). The CLI downloads your tenant's **IBD Skills** and starts a local MCP bridge (`jl mcp start`) so your coding agent drives all six IBD phases locally in your IDE and Git workflow.
- **Hybrid Flow** — Capture the intent and review the PRD with domain experts in the browser, hand off through your Git repository, and complete specification review, deterministic tool code, and AI evals in your local IDE.

### Choosing the Right Agent Path

| Path | When to Choose It | Canonical Guide |
|---|---|---|
| **Joule Studio: Creating AI Agents** *(Recommended default)* | Building new custom agents with zero infrastructure ops, automatic Joule Work registration, built-in Cloud Identity principal propagation, and Knowledge Graph / LeanIX grounding. | [Joule Studio: Creating AI Agents](https://btp-ai-bp.docs.sap/docs/technical-view/agentic-ai/concepts/joule-studio-ai-agents) |
| **Joule Studio: Extending AI Agents** | Adding company-specific instructions, tools, or hooks to an **SAP-delivered agent** (clean-core extension without modifying standard agent code). | [Joule Studio: Extending AI Agents](https://btp-ai-bp.docs.sap/docs/technical-view/agentic-ai/concepts/joule-studio-extending-ai-agents) |
| **Pro-Code: Creating AI Agents** | Building custom **ReAct** or **LangGraph** agents deployed in your own **Cloud Foundry** or **Kyma** subaccount when you need third-party MCP servers, custom UIs, specific regional compliance, or non-default runtimes. | [Pro-Code: Creating AI Agents](https://btp-ai-bp.docs.sap/docs/technical-view/agentic-ai/concepts/pro-code-ai-agents) |
| **Joule Studio (Classic Edition)** | Maintaining existing content-based skills and agents already in production on the classic edition (GA since December 2025). | [Joule Studio Classic](https://btp-ai-bp.docs.sap/docs/technical-view/agentic-ai/concepts/joule-agent-builder) |

### Hands-On Tutorials & CodeJams

Practice Intent-Based Development and Joule Studio extensions directly on `developers.sap.com`:

- **Extend an SAP-Delivered Agent:** [Use Joule Studio to Extend the AP Invoice Agent](/tutorials/joule-studio-agent-extension/)
- **End-to-End IBD Agent Tutorials:** [Automated Processing of Balance Confirmations](/tutorials/balance-confirmation-agent/) · [Budgeting Agent for Cost Center Increases](/tutorials/budget-variance-agent/) · [Sales Goal Advisor Agent](/tutorials/build-a-sales-goal-advisor-agent/)
- **Domain & Workflow Scenarios:** [IT Incident Triage Agent with n8n & SAP Task Center](/tutorials/joule-studio-n8n-workflow-create/) · [Billing Completeness Data Product in Business Data Cloud](/tutorials/joule-studio-bdc-agent-create/) · [CX](/tutorials/joule-studio-cx-agent-create/) · [Finance Collection](/tutorials/joule-studio-fi-collection-assistant/) · [HR Onboarding](/tutorials/joule-studio-hr-onboarding-assistant/) · [SCM Equipment](/tutorials/joule-studio-scm-equipment-assistant/) · [Spend Supplier](/tutorials/joule-studio-spend-supplier-assistant/)
- **Joule Studio CodeJam Series:** [Start the 11-part hands-on CodeJam](/tutorials/joule-studio-codejam-0-overview/)

## Other Building Blocks

Below are the SAP Business AI Platform surfaces most teams combine with Joule Studio: [SAP Joule](https://help.sap.com/docs/joule), [SAP AI Agent Hub](https://help.sap.com/docs/ai-agent-hub/sap-ai-agent-hub/sap-ai-agent-hub-overview) for enterprise agent verification, [SAP AI Core](https://help.sap.com/docs/sap-ai-core) and Generative AI Hub for model serving and grounding, [SAP AI Launchpad](https://help.sap.com/docs/sap-ai-launchpad), and [SAP RPT-1](https://rpt.cloud.sap) for tabular predictions. The full curated shelf catalog follows.
