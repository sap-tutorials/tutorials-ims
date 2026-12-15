---
title: Using Joule Chat
description: The in-page assistant that helps you understand tutorial steps and find what to learn next.
---

# Using Joule Chat

Joule is the in-page assistant that helps you make sense of tutorials and figure out what to learn next.

## What it is

A small floating chat button appears on every tutorial page. Click it to open a conversation with Joule, an AI assistant scoped to the SAP tutorial corpus. You can also reach Joule from the global header on any non-tutorial page — same assistant, same history if you're signed in.

The chat opens as a side panel so you can keep reading the tutorial while you ask questions.

## What it's good at

Joule is most useful for three things:

- **Explaining a step in your own words.** If a step's instructions or output don't quite click, ask Joule to walk through what's happening and why. On tutorial pages, Joule already knows which tutorial and step you're on, so you don't need to paste anything in.
- **Suggesting what to learn next.** Ask "what should I do next?" and Joule looks at what you've completed to recommend tutorials and missions that build on your history.
- **Telling you where you are.** Ask "what step am I on?" or "what's next?" and Joule answers from the page context — handy when you've stepped away and come back.

## What it isn't

Joule is not a generic chatbot. It only knows the SAP tutorial corpus and a small set of related SAP documentation. If you ask something off-topic — your travel plans, a generic coding puzzle, current news — it will tell you it can't help and steer you back to learning topics.

Don't paste private data, customer data, or credentials into the chat. Treat it like any other assisted tool.

## Joule Memory

When you're signed in, **Joule Memory** lets Joule remember durable facts about your setup — such as your tech stack, IDE/OS environment, preferred response style, and learning goals — across conversations and connected MCP IDE clients.

- **Explicit commands work out of the box.** Tell Joule directly what to remember or forget:
  - *"Joule, remember I use CAP with TypeScript on macOS."*
  - *"Prefer concise answers with runnable CLI commands."*
  - *"Forget that I use HANA 2.0."*
- **Inline feedback with 1-click Undo.** Whenever Joule saves, updates, or forgets a memory, a subtle **"Memory saved"** / **"Memory updated"** pill appears right in the chat turn with **Undo** (reverts immediately) and **Manage** buttons.
- **Auto-save from chat is strictly opt-in.** Background/automatic saving from ordinary chat turns is **off by default**. You can turn it on (or off again at any time) using the **Auto-save durable preferences from chat (Opt-in)** toggle in your Memory settings.
- **Full self-service control.** Open **Joule Memory** from the Joule panel header (or from your header user menu → **Joule Memory** at `/me/#joule-memory`) to:
  - Pause or resume Joule Memory without losing saved items.
  - Add, filter by category, edit, or delete individual memories.
  - Export your profile as **JSON** or **Markdown**.
  - Permanently **Clear All Memories**.
- **Do not save secrets or personal data.** Joule Memory is for general developer preferences only — never store passwords, API keys, BTP service keys, tokens, email addresses, or customer data. Built-in guardrails automatically block credentials, PII, and unsafe directives before anything is saved.

## Privacy

Your chat history is yours. It's not shared with other users.

- **Anonymous users** get a session-scoped history that lives in your browser for the current visit.
- **Signed-in users** get history saved to your account so you can pick up later from another device.

You can clear your chat history any time from the menu inside the chat panel.
