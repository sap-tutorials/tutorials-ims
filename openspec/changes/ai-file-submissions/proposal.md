## Why

Tutorial learners sometimes create a source file, configuration file, or exported JSON artifact (such as a workflow or CDS model) that needs AI grading against the step goal. Today, `[CODECHECK_N]` only accepts manual copy-and-paste into a textarea, which is error-prone for whole files and lacks a mandatory malware-scanning gate for uploaded file bytes (#3367).

## What Changes

- Add a **Choose file** mode alongside **Paste code** in the `CodeCheck.vue` island (`hugo-apps/src/code-check/CodeCheck.vue`) so learners can select a local UTF-8 text file, inspect a read-only preview with filename and byte size, replace or remove the file, and explicitly submit it for AI grading.
- Extend `POST /api/codecheck` (`srv/lib/code-check-handler.js` and `srv/server.js`) to accept single-file payloads (`{ tutorialSlug, stepNumber, file: { fileName, contentBase64 }, language }`) while preserving backward compatibility with `{ tutorialSlug, stepNumber, submittedCode, language }` and rejecting dual-mode payloads.
- Introduce a fail-closed **SAP BTP Malware Scanning Service** adapter (`srv/lib/malware-scanner.js`) using the canonical `malware-scanner` (`clamav` plan) `POST https://<uri>/scan` contract (mTLS or Basic Auth from `VCAP_SERVICES` / `cds.env.requires.malwareScanner`), gating submissions before `dispatchCheckCode()` and before any `CodeCheckSubmissions` persistence.
- Enforce strict byte-identity between scanned bytes and AI-graded UTF-8 text: reconstruct the raw `Buffer`, validate size (`<= 20,000` bytes) and UTF-8 text eligibility (no NUL bytes or invalid UTF-8 sequences), scan the exact buffer, and only decode that scanned buffer for AI grading on an explicit clean verdict (`malwareDetected === false && encryptedContentDetected === false`).
- Add structured error handling and accessible UI states for malware-scan rejections (`malware_detected`, `encrypted_content`, `scan_unavailable`, `invalid_file`, `too_long`) without logging or persisting rejected file contents.

## Capabilities

### New Capabilities
- `ai-codecheck-file-upload`: Single-file UTF-8 text selection, read-only preview, byte-preserving transport, and mandatory fail-closed BTP Malware Scanning gate for `POST /api/codecheck`.

### Modified Capabilities

## Impact

- **Frontend (`hugo-apps/src/code-check/CodeCheck.vue`)**: Adds accessible mode toggle (`Paste code` / `Choose file`), `<input type="file">`, client-side UTF-8 and 20 KB validation, read-only file preview, privacy/security notice, and error message strips for scan/file outcomes.
- **Backend (`srv/server.js`, `srv/lib/code-check-handler.js`, `srv/lib/malware-scanner.js`)**: Raises `/api/codecheck` JSON body limit from `64kb` to `96kb` (to accommodate Base64 overhead for a 20 KB file), adds UTF-8/binary validation, wires the fail-closed malware-scanning gate across submissions, and maps scanner verdicts to HTTP status codes (`422` for `malware_detected` / `encrypted_content`, `503` for `scan_unavailable`).
- **BTP / MTA Configuration (`package.json`, `.deploy/mta.yaml`, `mta.yaml`)**: Configures `cds.requires.malwareScanner` (`vcap.label: "malware-scanner"`) and binds the `tutorials-malware-scanner` (`malware-scanner`, `clamav` plan) managed service to `tutorials-srv` with fail-closed enforcement.
- **Tests (`test/unit/malware-scanner.test.js`, `test/unit/code-check-handler.test.js`, `test/e2e/code-check-file-upload.spec.ts`)**: Unit tests for mTLS/Basic auth scanner calls, EICAR/infected/encrypted/timeout/unavailable outcomes, Base64/UTF-8/NUL validation, and Playwright E2E spec for the UI flow.
