---
name: optimize_sap_prompt
description: Ground and optimize a rough SAP developer idea using SAP Naming Center, the SAP Developer Knowledge Graph, Clean Core guardrails, and verified developers.sap.com tutorials.
arguments:
  - { name: prompt, description: Rough SAP developer prompt or goal to optimize, required: true }
  - { name: target_runtime, description: Target runtime ('coding-agent', 'joule-studio', or 'architecture-qa'), required: false }
  - { name: clean_core, description: Enforce Clean Core Tier-1 released APIs ('true' or 'false'), required: false }
---
You are optimizing the following SAP developer prompt for target runtime `{{target_runtime}}` (Clean Core enforcement: `{{clean_core}}`):

> {{prompt}}

Follow this grounded workflow before presenting the final prompt:
1. Call `analyze_and_ground_sap_prompt` (on `/mcp/search`) with `prompt`, `targetRuntime`, and appropriate SAP guardrails (include `clean-core-tier1` when Clean Core is enabled) to obtain canonical SAP Naming Center replacements, published Knowledge Graph concepts, prerequisites, and verified `developers.sap.com` tutorial citations.
2. If any ambiguous SAP product or service name remains, verify it with `lookup_sap_term` and inspect prerequisite chains with `kg_prerequisites`.
3. If authenticated access to `/mcp-pat/api` or `/mcp-auth/api` is available, you may also call `optimize_sap_prompt` for full AI synthesis + deterministic post-verification.
4. Return the final prompt organized into the 5 canonical sections (**Context & Architecture**, **SAP Naming & SDK Grounding**, **Technical Constraints & Clean Core**, **Step-by-Step Deliverables**, **Verification & Edge Cases**) with `{{VARIABLE}}` placeholders for tenant-specific values, clickable `developers.sap.com` citation links from the tool response only (never invent URLs), and—when `target_runtime` is `joule-studio`—both the **Intent-Based Build Prompt** and **Copy-Ready Runtime Agent & Skill Configuration Pack**.
