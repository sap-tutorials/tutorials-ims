## 1. BTP Malware Scanning Service Adapter

- [x] 1.1 Create `srv/lib/malware-scanner.js` implementing `createMalwareScanner()` and `defaultScanSubmission()` with BTP `malware-scanner` (`POST https://<uri>/scan`, mTLS X.509 + Basic Auth, bounded timeout, concurrency semaphore, EICAR-aware mocked mode for local/dev, and normalized outcomes: `clean`, `malware_detected`, `encrypted_content`, `scan_unavailable`).
- [x] 1.2 Configure `cds.requires.malwareScanner` (`vcap.label: "malware-scanner"`) in `package.json` and check `.deploy/mta.yaml` `srv-qa` copy list if needed.
- [x] 1.3 Write unit tests in `test/unit/malware-scanner.test.js` covering clean verdicts, `malwareDetected: true`, `encryptedContentDetected: true`, expired mTLS certificates, Basic Auth fallback, non-2xx/timeout/unconfigured fail-closed behavior, and EICAR mock detection.

## 2. Code-Check Endpoint Single-File & Malware-Gate Integration

- [x] 2.1 Update `srv/lib/code-check-handler.js` to accept `{ file: { fileName, contentBase64 } }` alongside `submittedCode` (mutually exclusive), block credential filenames (`.env`, `.pem`, `.key`, `.p12`, `.pfx`, `id_rsa`), validate strict Base64 + `<= 20,000` bytes + fatal UTF-8 + no NUL bytes, run `scanSubmission` fail-closed before rate-limit recording and `dispatchCheckCode()`, and decode `submittedCode` from the exact scanned `Buffer`.
- [x] 2.2 Update `srv/server.js` to pass `scanSubmission: defaultScanSubmission` into `makeCodeCheckHandler` and raise the `/api/codecheck` `express.json` limit from `64kb` to `96kb`.
- [x] 2.3 Extend `test/unit/code-check-handler.test.js` with unit tests for single-file Base64 submissions, byte-identity preservation, dual-mode rejection, disallowed filenames, binary/NUL/invalid-UTF-8 rejection, >20 KB rejection, `422 malware_detected`, `422 encrypted_content`, and `503 scan_unavailable` fail-closed responses.

## 3. CodeCheck Vue Island File Upload UI & E2E Spec

- [x] 3.1 Update `hugo-apps/src/code-check/CodeCheck.vue` with **Paste code** / **Choose file** mode toggle, local file selection (`File.arrayBuffer()`), client-side size/UTF-8/NUL/filename validation, read-only preview with filename and formatted byte size, **Replace file** / **Remove** actions, privacy/credentials warning notice, and error message strips for `invalid_file`, `malware_detected`, `encrypted_content`, and `scan_unavailable`.
- [x] 3.2 Add unit/component or Playwright E2E coverage (`test/e2e/code-check-file-upload.spec.ts`) verifying file selection preview without auto-submit, error strips, and clean submission flow.

## 4. Phase 2: Multi-File Submissions & Expected File Policy (`###Files`)

- [x] 4.1 Extend `scripts/parsers/codecheck.ts`, `scripts/parsers/types.ts`, `db/schema.cds` (`CodeCheckSpecs.files`), `srv/lib/code-check-spec-publish.js`, and `hugo/layouts/partials/codecheck-mount.html` to parse and publish optional `###Files` expectations (`Array<{ path, required }>`).
- [x] 4.2 Extend `srv/lib/code-check-handler.js`, `srv/lib/code-check-tool.js`, and `srv/lib/code-check-prompt.js` to accept `files: Array<{ path, contentBase64 }>` (up to 5 files, 20 KB total), scan every file fail-closed through BTP Malware Scanning, enforce author-declared required files (`400 missing_required_files`), and format per-file sections (`### File: <path>`) in the AI prompt.
- [x] 4.3 Extend `hugo-apps/src/code-check/CodeCheck.vue` and `hugo-apps/src/code-check/main.ts` to support selecting up to 5 files, switching preview tabs per file, showing the expected-files checklist, and surfacing `too_many_files` / `missing_required_files` error strips.
