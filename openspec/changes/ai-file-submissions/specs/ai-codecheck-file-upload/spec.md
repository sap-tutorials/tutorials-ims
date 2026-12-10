## ADDED Requirements

### Requirement: Learner can select and preview a local UTF-8 text file for AI code-check
The `CodeCheck` UI component SHALL provide an input mode switcher allowing the learner to choose between pasting code (`Paste code`) and selecting a single local text file (`Choose file`). Selecting a file MUST NOT automatically trigger a network request; the submission MUST occur only when the learner activates the submit button.

#### Scenario: Selecting a valid UTF-8 text file shows read-only preview without auto-submitting
- **WHEN** a signed-in learner switches to `Choose file` mode and selects a valid UTF-8 text file of 20,000 bytes or fewer
- **THEN** the component displays the file name, byte size, and a read-only text preview, enables the submit button, and makes no network request until the learner clicks submit

#### Scenario: Selecting an oversized or binary file is rejected client-side
- **WHEN** a learner selects a file larger than 20,000 bytes or a file containing NUL bytes or invalid UTF-8 sequences
- **THEN** the component rejects the file without making a network request and displays a warning message strip explaining the size or text-format constraint

#### Scenario: Replacing or removing a selected file clears prior verdict state
- **WHEN** a learner has a displayed verdict or error and removes or replaces the selected file
- **THEN** the component clears the prior verdict and error state and focuses the file input control

### Requirement: Code-check endpoint accepts byte-preserving single-file submissions
`POST /api/codecheck` SHALL accept a JSON payload with `{ tutorialSlug, stepNumber, file: { fileName, contentBase64 }, language }` in addition to the existing `{ tutorialSlug, stepNumber, submittedCode, language }` payload, and MUST reject requests that supply both `submittedCode` and `file` or omit both.

#### Scenario: Dual-mode or malformed file payload returns 400
- **WHEN** a client sends a request to `POST /api/codecheck` containing both `submittedCode` and `file`, or a `file` object with missing `fileName`, disallowed credential filename (`.env`, `.pem`, `.key`), invalid Base64, NUL bytes, or invalid UTF-8
- **THEN** the server responds with HTTP `400` and `{ error: 'invalid_body' }` or `{ error: 'invalid_file' }` without calling the LLM or persisting a `CodeCheckSubmissions` row

#### Scenario: Decoded file exceeding 20,000 bytes returns 400 too_long
- **WHEN** a client sends a `file.contentBase64` payload whose decoded byte length exceeds 20,000 bytes
- **THEN** the server responds with HTTP `400` and `{ error: 'too_long' }` without calling the LLM

### Requirement: Mandatory fail-closed BTP Malware Scanning gate before AI grading
The server MUST scan the reconstructed submission bytes using the SAP BTP Malware Scanning Service (`POST https://<uri>/scan`) before invoking `dispatchCheckCode()` and before persisting any record to `CodeCheckSubmissions`. Only submissions receiving an explicit clean verdict (`malwareDetected === false` and `encryptedContentDetected === false`) SHALL proceed to AI grading, and the text passed to `dispatchCheckCode()` MUST be decoded from the exact byte buffer that passed scanning.

#### Scenario: Clean file passes malware scan and is graded by AI
- **WHEN** an authenticated learner submits a valid UTF-8 file and the malware scanner returns `malwareDetected: false` and `encryptedContentDetected: false`
- **THEN** the server decodes the scanned byte buffer to UTF-8 text, invokes `dispatchCheckCode()`, persists the graded result to `CodeCheckSubmissions`, and returns HTTP `200` with the structured verdict

#### Scenario: Infected file is blocked fail-closed without AI grading or persistence
- **WHEN** an authenticated learner submits a file for which the malware scanner returns `malwareDetected: true`
- **THEN** the server responds with HTTP `422` and `{ error: 'malware_detected' }`, does not call the LLM, does not insert into `CodeCheckSubmissions`, does not log the file contents, and does not charge the learner's rate-limit quota

#### Scenario: Encrypted or unscannable content is blocked fail-closed
- **WHEN** the malware scanner returns `encryptedContentDetected: true`
- **THEN** the server responds with HTTP `422` and `{ error: 'encrypted_content' }` without calling the LLM or persisting the submission

#### Scenario: Unavailable or unconfigured malware scanner fails closed for file uploads
- **WHEN** a learner submits a `file` payload and the BTP Malware Scanning service is unconfigured, unreachable, times out, or returns a non-2xx response
- **THEN** the server responds with HTTP `503` and `{ error: 'scan_unavailable' }` without calling the LLM or persisting the submission
