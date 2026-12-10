## Context

Tutorial steps with `[CODECHECK_N]` blocks in `rules.vr` render the `CodeCheck.vue` island (`hugo-apps/src/code-check/CodeCheck.vue`) which sends learner code to `POST /api/codecheck` (`srv/lib/code-check-handler.js`). Today, learners must copy and paste code into a `<textarea>`. Issue #3367 requests letting learners upload a text file to be checked by AI, with mandatory server-side SAP BTP Malware Scanning before AI grading.

### SAP BTP Malware Scanning Service Contract (Verified from `@cap-js/attachments` v4.0.1 & SAP BTP Reference)

- **Service offering & plan**: `malware-scanner`, plan `clamav` (`vcap.label: "malware-scanner"`), provisioned as `tutorials-malware-scanner` in `tutorial-system` (`dev` space) and wired into `.deploy/mta.yaml` and `mta.yaml` on `tutorials-srv`. Live DEV proof verified both clean (`status: "clean"`, `mimeType: "text/plain"`) and EICAR (`status: "malware_detected"`, ClamAV finding) verdicts against `https://malware-scanner.cf.eu10.hana.ondemand.com/scan`.
- **Endpoint**: `POST https://<credentials.uri>/scan` with raw file bytes streamed as the HTTP request body.
- **Authentication**:
  - **Preferred (mTLS)**: `credentials.certificate` and `credentials.key` passed as `cert` and `key` to Node `https.request`, with X.509 expiration check (`crypto.X509Certificate`).
  - **Fallback (Basic Auth)**: `credentials.username` and `credentials.password` passed via `Authorization: Basic <base64>`.
- **Response payload (`200 OK`)**:
  ```json
  {
    "malwareDetected": false,
    "encryptedContentDetected": false,
    "scanSize": 1234,
    "finding": "...",
    "mimeType": "text/plain",
    "SHA256": "..."
  }
  ```
- **Rate-limiting / transient status**: `429 Too Many Requests` (with optional `Retry-After` header) or `5xx` / timeout.

## Goals / Non-Goals

**Goals:**
- Let learners switch between **Paste code** and **Choose file** in `CodeCheck.vue`, select a single UTF-8 text file (`<= 20,000` bytes), inspect a read-only preview with filename and byte size, replace/remove the file, and explicitly submit it.
- Preserve exact file bytes from browser selection to server-side malware scanning via Base64-encoded JSON (`file: { fileName, contentBase64 }`) on `POST /api/codecheck`.
- Enforce a shared, fail-closed malware-scanning gate before `dispatchCheckCode()` and before any `CodeCheckSubmissions` persistence.
- Guarantee byte-identity: reconstruct a single `Buffer` on the server, validate byte length (`<= 20,000`), verify valid UTF-8 text without NUL bytes, scan that exact `Buffer`, and decode that same `Buffer` for AI grading only after an explicit clean verdict (`malwareDetected === false && encryptedContentDetected === false`).
- Keep existing `[CODECHECK_N]` authoring syntax in `rules.vr` unchanged for single-file submissions.

**Non-Goals:**
- ZIP archives, tarballs, or directory uploads.
- Binary document formats (PDF, DOCX, images, compiled artifacts).
- Executing uploaded code, installing dependencies, or following URLs/imports inside submissions.
- Storing raw uploaded files in object storage or creating a new HANA attachment table (`CodeCheckSubmissions.submittedCode` remains the sole persistence for clean, graded text).

## Decisions

### 1. Transport Format: Bounded JSON with `file.contentBase64` on `POST /api/codecheck`
- **Choice**: Extend `POST /api/codecheck` to accept either `submittedCode: string` (paste mode) OR `file: { fileName: string, contentBase64: string }` (file mode), mutually exclusive. Increase Express JSON limit on `/api/codecheck` from `64kb` to `96kb` so a 20 KB file (~27 KB Base64) plus metadata fits comfortably while still bounding memory.
- **Rationale**: Preserves exact raw bytes from the learner's disk for malware scanning without introducing `multipart/form-data` parsers (`multer`/`busboy`) or temporary disk files, and reuses existing CSRF + XSUAA middleware on `/api/codecheck`.
- **Alternatives considered**:
  - *Client-side `File.text()` into `submittedCode`*: Normalizes line endings/BOM in the browser before the server sees the bytes, violating the requirement to scan the original uploaded file bytes.
  - *Multipart upload endpoint*: Adds extra parser dependencies and CSRF/stream complexity for a payload capped at 20 KB.

### 2. Shared Fail-Closed Malware-Scanning Gate
- **Choice**: Build `srv/lib/malware-scanner.js` with `createMalwareScanner()` supporting BTP `malware-scanner` credentials (mTLS and Basic Auth) plus a development/test mock mode (which detects the standard EICAR test signature as `malware_detected` so local/E2E tests can exercise both clean and infected flows). Wire `scanSubmissionBytes(buffer, { fileName, isFileUpload })` into `makeCodeCheckHandler` BEFORE rate-limit recording and BEFORE `dispatchCheckCode()`.
- **When scanning runs**:
  - **File submissions (`file` payload)**: Malware scanning is ALWAYS required. If the scanner is unconfigured, unreachable, times out, or returns an unexpected response, fail closed with `503 { error: 'scan_unavailable' }`.
  - **Paste submissions (`submittedCode` payload)**: When a malware scanner is configured (or `MALWARE_SCAN_REQUIRED === 'true'`), pasted UTF-8 bytes also pass through the exact same scanner gate so the paste format cannot be used to bypass scanning.
- **Verdict mapping**:
  - `malwareDetected === false && encryptedContentDetected === false` → `clean` (proceed to AI grading).
  - `malwareDetected === true` → `422 { error: 'malware_detected' }` (do not call LLM, do not persist to `CodeCheckSubmissions`, do not count against rate limit).
  - `encryptedContentDetected === true` → `422 { error: 'encrypted_content' }` (fail closed).
  - Scanner error / timeout / missing credentials / expired mTLS cert → `503 { error: 'scan_unavailable' }` (fail closed).

### 3. Strict UTF-8 & Text Eligibility Validation
- **Choice**: Validate the reconstructed `Buffer` using `TextDecoder('utf-8', { fatal: true })` and reject any buffer containing `0x00` (NUL byte) or empty/whitespace-only decoded text with `400 { error: 'invalid_file' }` (or `400 { error: 'too_long' }` when `buffer.byteLength > 20_000`). Strip a leading UTF-8 BOM (`\uFEFF`) only when producing the `submittedCode` string passed to `dispatchCheckCode` after scanning succeeds.
- **Rationale**: Prevents binary files disguised with `.txt`/`.js` extensions from reaching either the LLM prompt or `CodeCheckSubmissions`.

### 4. Read-Only File Preview in `CodeCheck.vue`
- **Choice**: In **Choose file** mode, selecting a file reads `File.arrayBuffer()` in the browser, validates `byteLength <= 20_000`, checks `TextDecoder('utf-8', { fatal: true })` and absence of NUL bytes, Base64-encodes the exact bytes, and renders a read-only `<pre>` preview with filename, formatted byte size, and **Replace file** / **Remove** buttons.
- **Rationale**: Keeps a 1:1 guarantee that the previewed file corresponds to the exact bytes sent to the BTP Malware Scanner. If a learner wants to hand-edit the text, they can switch to **Paste code** mode.

## Risks / Trade-offs

- **[Risk] `malware-scanner` service entitlement is not yet provisioned in `tutorial-system` CF space** → **Mitigation**: Keep `Paste code` working when `malware-scanner` is unbound (unless `MALWARE_SCAN_REQUIRED=true`), while `Choose file` fails closed with a clear user-facing message (`File scanning is currently unavailable. Please paste your code or try again later.`) until the `malware-scanner` (`clamav`) service instance is provisioned and bound in BTP. Document the exact `cf create-service malware-scanner clamav tutorials-malware-scanner` and `.deploy/mta.yaml` binding snippets.
- **[Risk] Learner uploads `.env` or private keys by mistake** → **Mitigation**: Display a clear warning banner before submission (`Do not upload credentials, private keys, or personal data`), restrict the file picker's default `accept` filter to common code/config extensions (`.cds,.js,.ts,.mjs,.cjs,.json,.yaml,.yml,.xml,.html,.css,.sql,.txt,.md,.abap,.py,.java,.sh`), and block obvious `.env` / PEM private-key filenames (`id_rsa`, `.pem`, `.key`, `.p12`, `.pfx`, `.env`) client-side and server-side with `400 { error: 'invalid_file' }`.
- **[Risk] Stale step-completion state when replacing a file** → **Mitigation**: Clearing or replacing a file in `CodeCheck.vue` resets the displayed verdict and error state immediately.
