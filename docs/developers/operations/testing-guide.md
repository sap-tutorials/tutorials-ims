---
title: Testing Guide
description: Vitest projects, hybrid write safety, layout, and how to run a single file.
---

# Testing Guide

> Source: extracted from project README, 2026-05-25.

Six Vitest projects defined in [vitest.config.ts](../../../vitest.config.ts) — each with its own include pattern, environment, and prerequisites:

| Project | Command | Backing store / target | Use |
| --- | --- | --- | --- |
| `unit` | `npm test` | In-memory SQLite (mock auth) | Default fast suite — pure-fn, parsers, CDS handlers, shared `srv/lib/` modules. Watch mode via `npm run test:watch` |
| `hybrid` | `npm run test:hybrid` | Real prod HDI via `cds bind --exec` | Schema deploy, HANA sequences, views, developer workflow, admin CRUD, search, vector round-trip, recommendations, audit/feedback. Requires `cf login` to DEV |
| `hybrid-qa` | `cds bind --exec -- npx vitest run --project hybrid-qa` | Real QA HDI (`hana-tutorials-db-qa`) | Author-channel parity tests; uses `pool: 'forks'` + `_guard.js` write protection |
| `smoke` | `npm run test:smoke` | Deployed approuter + srv over HTTP | Health, public endpoints, auth enforcement, OData metadata, content serve, search, WebSocket handshake, redirects, SEO/JSON-LD, QA routes. Set `SMOKE_BASE_URL` + `SMOKE_SRV_URL` |
| `a11y` | `npm run test:a11y` | Deployed approuter (Lighthouse CI) | WCAG smoke; full Lighthouse via `npm run test:a11y:lighthouse`, summary via `npm run test:a11y:summary` |
| `e2e` | `npm run test:e2e` | Deployed approuter (Playwright, headless Chromium) | Admin-UI browser smoke — one happy path per UI surface (tutorial serve, admin-shell, scanner, analytics-explorer, display-app). Post-deploy non-gating. Set `SMOKE_BASE_URL` (or `PLAYWRIGHT_BASE_URL`) + `SMOKE_TECH_USER`/`SMOKE_TECH_PASSWORD`. Self-skips when env absent. See [`test/e2e/README.md`](../../../test/e2e/README.md) |

`npm run test:all` runs the full matrix under `cds bind --exec` (so hybrid + hybrid-qa get real bindings).

> **Agents and local runs:** the full in-process suites (`npm test`, `test:all`, `test:a11y`, bare `vitest run`) are blocked locally by the agent hook `.claude/hooks/block-full-test-suite.sh` - they peg the machine and run in CI instead. Run scoped tests (`npm test -- <file-or-pattern>`, `npx vitest run <path>`); `test:smoke`, `test:e2e`, and `test:hybrid` are allowed. Wrap noisy runs in `scripts/quiet-run.sh` / `scripts/quiet-run.ps1`.

#### Hybrid write safety

`test/hybrid/_guard.js` (and the `hybrid-qa` setup file) check `ALLOW_HYBRID_WRITES=true` before any INSERT/UPDATE/DELETE. Test data is prefixed with `__TEST__` and removed in `afterAll`. The guard exists because hybrid suites hit the same DEV HDI that powers the deployed app — a leaked write is a real write.

#### Layout

- `test/unit/`, `test/lib/`, `test/jobs/`, `test/parsers/`, `test/integration/`, `test/srv-qa/` — picked up by `unit` (also pulls `srv/**/__tests__/`, `scripts/__tests__/`, and `app/analytics-explorer/src/**/__tests__/`)
- `test/hybrid/` — ~190 hybrid suites
- `test/hybrid-qa/` — QA-channel parity
- `test/smoke/` — ~87 smoke suites; CI runs them automatically after deploy via [.github/workflows/deploy.yml](../../../.github/workflows/deploy.yml)
- `test/a11y/` — Lighthouse CI config + summary script
- `test/e2e/` — Playwright admin-UI smoke specs (sixth project, #1338); see [`test/e2e/README.md`](../../../test/e2e/README.md)
- `test/fixtures/` — Shared fixture data (no test files)

#### Running a single file

```bash
npx vitest run test/lib/mail-client.test.js                 # one unit file
npx vitest run --project smoke test/smoke/health.test.js    # one smoke file
cds bind --exec -- npx vitest run test/hybrid/views.test.js # one hybrid file
```
