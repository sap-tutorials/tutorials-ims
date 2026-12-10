<!--
  Code-check island: paste box OR single-file upload + structured pass/partial/fail verdict UI.
  Lazily mounted on .step-codecheck-mount when present on a tutorial page.
  POSTs to /api/codecheck; handles 200/400/401/422/429/500/503.
  Ask-Joule handoff uses window.joule.openWithMessage (joule.js global).
-->
<template>
  <div class="cc">
    <!-- Unauthenticated: hide input controls, show sign-in prompt -->
    <template v-if="error === 'unauthenticated'">
      <p class="cc__goal">{{ goal }}</p>
      <ui5-message-strip design="Warning" hide-close-button>
        Sign in to check your code.
        <a href="/login" class="cc__login-link">Sign in</a>
      </ui5-message-strip>
    </template>

    <!-- Normal flow -->
    <template v-else>
      <p v-if="goal" class="cc__goal">{{ goal }}</p>

      <ul v-if="hints.length > 0" class="cc__hints">
        <li v-for="h in hints" :key="h">{{ h }}</li>
      </ul>

      <!-- Input mode switcher: Paste code vs Choose file (#3367) -->
      <div class="cc__mode-tabs" role="tablist" aria-label="Submission input method">
        <button
          type="button"
          role="tab"
          class="cc__mode-tab"
          :class="{ 'is-active': inputMode === 'paste' }"
          :aria-selected="inputMode === 'paste'"
          :disabled="submitting"
          @click="switchMode('paste')"
        >Paste code</button>
        <button
          type="button"
          role="tab"
          class="cc__mode-tab"
          :class="{ 'is-active': inputMode === 'file' }"
          :aria-selected="inputMode === 'file'"
          :disabled="submitting"
          @click="switchMode('file')"
        >Choose file</button>
      </div>

      <!-- Mode 1: Paste code -->
      <textarea
        v-if="inputMode === 'paste'"
        ref="textareaRef"
        v-model="code"
        class="cc__textarea"
        :disabled="submitting"
        rows="10"
        style="font-family: monospace; width: 100%; box-sizing: border-box;"
        placeholder="Paste your code here…"
        aria-label="Code to check"
      ></textarea>

      <!-- Mode 2: Choose UTF-8 text file (#3367) -->
      <div v-else class="cc__file-panel">
        <input
          ref="fileInputRef"
          type="file"
          class="cc__file-input"
          :accept="ACCEPTED_EXTENSIONS"
          :disabled="submitting"
          aria-label="Choose text file to check"
          @change="onFileSelected"
        />

        <div v-if="!selectedFile" class="cc__file-picker">
          <ui5-button
            design="Default"
            :disabled="submitting"
            @click="triggerFilePicker"
          >Choose text file…</ui5-button>
          <span class="cc__file-hint">UTF-8 text file, up to 20 KB</span>
        </div>

        <div v-else class="cc__file-selected">
          <div class="cc__file-meta">
            <span class="cc__file-name">{{ selectedFile.fileName }}</span>
            <span class="cc__file-size">({{ formatBytes(selectedFile.byteLength) }})</span>
            <div class="cc__file-actions">
              <ui5-button
                design="Transparent"
                :disabled="submitting"
                @click="triggerFilePicker"
              >Replace file</ui5-button>
              <ui5-button
                design="Transparent"
                :disabled="submitting"
                @click="clearSelectedFile"
              >Remove</ui5-button>
            </div>
          </div>
          <pre
            class="cc__file-preview"
            aria-label="Selected file preview"
          >{{ selectedFile.previewText }}</pre>
        </div>

        <p class="cc__privacy-note">
          Do not upload credentials, private keys, or personal data. Uploaded files are scanned for malware and sent to AI for grading evaluation.
        </p>
      </div>

      <!-- Error strips (non-unauthenticated errors) -->
      <ui5-message-strip
        v-if="error === 'rate_limited'"
        design="Warning"
        class="cc__strip"
        hide-close-button
      >You have used your hourly checks. Try again in {{ Math.ceil(retryAfter / 60) }} min.</ui5-message-strip>

      <ui5-message-strip
        v-else-if="error === 'too_long'"
        design="Warning"
        class="cc__strip"
        hide-close-button
      >Code or file is too large (maximum 20 KB / ~500 lines).</ui5-message-strip>

      <ui5-message-strip
        v-else-if="error === 'invalid_file'"
        design="Warning"
        class="cc__strip"
        hide-close-button
      >{{ fileErrorDetail || 'Selected file must be a non-empty UTF-8 text file (no binary or credential/key files).' }}</ui5-message-strip>

      <ui5-message-strip
        v-else-if="error === 'malware_detected'"
        design="Negative"
        class="cc__strip"
        hide-close-button
      >The uploaded file was blocked by security scanning. Please choose a clean text file.</ui5-message-strip>

      <ui5-message-strip
        v-else-if="error === 'encrypted_content'"
        design="Warning"
        class="cc__strip"
        hide-close-button
      >Encrypted or password-protected content cannot be scanned. Please upload a plain UTF-8 text file.</ui5-message-strip>

      <ui5-message-strip
        v-else-if="error === 'scan_unavailable'"
        design="Warning"
        class="cc__strip"
        hide-close-button
      >File security scanning is temporarily unavailable. Please try again or use Paste code.</ui5-message-strip>

      <ui5-message-strip
        v-else-if="error === 'disabled'"
        design="Warning"
        class="cc__strip"
        hide-close-button
      >Code-check is currently disabled.</ui5-message-strip>

      <ui5-message-strip
        v-else-if="error === 'internal'"
        design="Negative"
        class="cc__strip"
        hide-close-button
      >We hit an internal error. Please try again.</ui5-message-strip>

      <!-- Busy indicator while submitting -->
      <ui5-busy-indicator v-if="submitting" active class="cc__busy"></ui5-busy-indicator>

      <!-- Verdict section -->
      <template v-if="verdict">
        <ui5-message-strip
          :design="stripDesign(verdict.verdict)"
          class="cc__strip"
          hide-close-button
        >{{ verdict.summary }}</ui5-message-strip>

        <template v-if="verdict.correctAspects && verdict.correctAspects.length > 0">
          <p class="cc__section-title">What you got right</p>
          <ul class="cc__list">
            <li v-for="item in verdict.correctAspects" :key="item">{{ item }}</li>
          </ul>
        </template>

        <template v-if="verdict.suggestions && verdict.suggestions.length > 0">
          <p class="cc__section-title">Suggestions</p>
          <ul class="cc__list">
            <li v-for="item in verdict.suggestions" :key="item">{{ item }}</li>
          </ul>
        </template>

        <div class="cc__actions">
          <ui5-button design="Default" @click="reset">Try again</ui5-button>
          <ui5-button
            v-if="jouleAvailable"
            design="Transparent"
            @click="askJoule"
          >Ask Joule about this</ui5-button>
        </div>
      </template>

      <!-- Submit button (shown when no verdict yet) -->
      <div v-else class="cc__actions">
        <ui5-button
          design="Emphasized"
          :disabled="submitting || !canSubmit"
          @click="submit"
        >Check my code</ui5-button>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, nextTick } from 'vue'
import { csrfFetch } from '@shared/csrf-fetch'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MAX_CODE_BYTES = 20_000
const ACCEPTED_EXTENSIONS =
  '.cds,.js,.ts,.mjs,.cjs,.jsx,.tsx,.json,.yaml,.yml,.xml,.html,.css,.sql,.txt,.md,.abap,.py,.java,.sh,.properties,.graphql,.http'
const BLOCKED_FILENAME_RE =
  /(?:^|[\\/])(?:\.env(?:\..+)?|id_rsa(?:\..+)?|id_ed25519(?:\..+)?|.*\.(?:pem|key|p12|pfx|jks|keystore))$/i

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

const props = defineProps<{
  slug: string
  stepNumber: number
  goal: string
  language: string
  hints: string[]
  hasReference: boolean
}>()

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface VerdictShape {
  verdict: 'pass' | 'partial' | 'fail'
  summary: string
  suggestions: string[]
  correctAspects: string[]
}

interface SelectedFileState {
  fileName: string
  byteLength: number
  contentBase64: string
  previewText: string
}

type InputMode = 'paste' | 'file'

type ErrorCode =
  | 'rate_limited'
  | 'unauthenticated'
  | 'disabled'
  | 'too_long'
  | 'invalid_file'
  | 'malware_detected'
  | 'encrypted_content'
  | 'scan_unavailable'
  | 'internal'
  | null

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const inputMode = ref<InputMode>('paste')
const code = ref('')
const selectedFile = ref<SelectedFileState | null>(null)
const fileErrorDetail = ref('')
const verdict = ref<VerdictShape | null>(null)
const error = ref<ErrorCode>(null)
const submitting = ref(false)
const retryAfter = ref(0)
const textareaRef = ref<HTMLTextAreaElement | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)

// ---------------------------------------------------------------------------
// Computed
// ---------------------------------------------------------------------------

const jouleAvailable = computed(() =>
  typeof window !== 'undefined' &&
  typeof (window as any).joule?.openWithMessage === 'function'
)

const canSubmit = computed(() => {
  if (inputMode.value === 'file') {
    return Boolean(selectedFile.value && selectedFile.value.contentBase64)
  }
  return Boolean(code.value.trim())
})

// ---------------------------------------------------------------------------
// Methods
// ---------------------------------------------------------------------------

function stripDesign(v: 'pass' | 'partial' | 'fail'): string {
  return v === 'pass' ? 'Positive' : v === 'partial' ? 'Warning' : 'Negative'
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

function switchMode(mode: InputMode) {
  if (submitting.value || inputMode.value === mode) return
  inputMode.value = mode
  verdict.value = null
  error.value = null
  fileErrorDetail.value = ''
}

function triggerFilePicker() {
  if (submitting.value) return
  fileInputRef.value?.click()
}

function clearSelectedFile() {
  selectedFile.value = null
  verdict.value = null
  error.value = null
  fileErrorDetail.value = ''
  if (fileInputRef.value) {
    fileInputRef.value.value = ''
  }
}

async function onFileSelected(event: Event) {
  const input = event.target as HTMLInputElement | null
  const file = input?.files?.[0]
  verdict.value = null
  error.value = null
  fileErrorDetail.value = ''

  if (!file) return

  const fileName = file.name.trim()
  if (!fileName || BLOCKED_FILENAME_RE.test(fileName)) {
    selectedFile.value = null
    error.value = 'invalid_file'
    fileErrorDetail.value = 'Credential and key files (.env, .pem, .key, id_rsa) cannot be uploaded.'
    if (input) input.value = ''
    return
  }

  if (file.size > MAX_CODE_BYTES) {
    selectedFile.value = null
    error.value = 'too_long'
    if (input) input.value = ''
    return
  }

  if (file.size === 0) {
    selectedFile.value = null
    error.value = 'invalid_file'
    fileErrorDetail.value = 'The selected file is empty.'
    if (input) input.value = ''
    return
  }

  try {
    const arrayBuffer = await file.arrayBuffer()
    const bytes = new Uint8Array(arrayBuffer)

    if (bytes.byteLength > MAX_CODE_BYTES) {
      selectedFile.value = null
      error.value = 'too_long'
      if (input) input.value = ''
      return
    }

    for (let i = 0; i < bytes.byteLength; i++) {
      if (bytes[i] === 0x00) {
        selectedFile.value = null
        error.value = 'invalid_file'
        fileErrorDetail.value = 'Binary files are not supported. Please select a UTF-8 text file.'
        if (input) input.value = ''
        return
      }
    }

    const decoder = new TextDecoder('utf-8', { fatal: true })
    const decoded = decoder.decode(bytes).replace(/^\uFEFF/, '')
    if (!decoded.trim()) {
      selectedFile.value = null
      error.value = 'invalid_file'
      fileErrorDetail.value = 'The selected file contains only whitespace.'
      if (input) input.value = ''
      return
    }

    selectedFile.value = {
      fileName,
      byteLength: bytes.byteLength,
      contentBase64: bytesToBase64(bytes),
      previewText: decoded,
    }
  } catch {
    selectedFile.value = null
    error.value = 'invalid_file'
    fileErrorDetail.value = 'File could not be decoded as UTF-8 text.'
    if (input) input.value = ''
  }
}

async function submit() {
  if (!canSubmit.value || submitting.value) return
  submitting.value = true
  verdict.value = null
  error.value = null
  fileErrorDetail.value = ''
  try {
    const requestPayload =
      inputMode.value === 'file' && selectedFile.value
        ? {
            tutorialSlug: props.slug,
            stepNumber: props.stepNumber,
            file: {
              fileName: selectedFile.value.fileName,
              contentBase64: selectedFile.value.contentBase64,
            },
            language: props.language,
          }
        : {
            tutorialSlug: props.slug,
            stepNumber: props.stepNumber,
            submittedCode: code.value,
            language: props.language,
          }

    const res = await csrfFetch('/api/codecheck', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(requestPayload),
    })

    if (res.ok) {
      // 200: structured verdict — but error-shaped bodies also arrive as 200
      // (e.g. { verdict: 'error', errorReason: 'spec_missing' }). Guard before
      // casting so we never render an empty strip with 'summary' undefined.
      const body = await res.json()
      if (!body || !['pass', 'partial', 'fail'].includes(body.verdict)) {
        error.value = 'internal'
        return
      }
      verdict.value = body as VerdictShape
      error.value = null
      // Notify the page (tutorial.ts) so it can gate the step's Done button.
      document.dispatchEvent(new CustomEvent('tutorial:codecheck-verdict', {
        detail: {
          slug: props.slug,
          stepNumber: props.stepNumber,
          verdict: body.verdict,
        },
      }))
    } else if (res.status === 401) {
      error.value = 'unauthenticated'
    } else if (res.status === 400) {
      const body = await res.json().catch(() => ({}))
      if (body.error === 'too_long') {
        error.value = 'too_long'
      } else if (body.error === 'invalid_file') {
        error.value = 'invalid_file'
      } else {
        error.value = 'internal'
      }
    } else if (res.status === 422) {
      const body = await res.json().catch(() => ({}))
      error.value = body.error === 'encrypted_content' ? 'encrypted_content' : 'malware_detected'
    } else if (res.status === 429) {
      error.value = 'rate_limited'
      const header = res.headers.get('Retry-After')
      const n = parseInt(header ?? '', 10)
      retryAfter.value = Number.isFinite(n) && n > 0 ? n : 3600
    } else if (res.status === 503) {
      const body = await res.json().catch(() => ({}))
      error.value = body.error === 'scan_unavailable' ? 'scan_unavailable' : 'disabled'
    } else {
      error.value = 'internal'
    }
  } catch {
    error.value = 'internal'
  } finally {
    submitting.value = false
  }
}

function reset() {
  verdict.value = null
  error.value = null
  fileErrorDetail.value = ''
  // code or selectedFile is intentionally kept so the learner can iterate or replace
  nextTick(() => {
    if (inputMode.value === 'paste') {
      textareaRef.value?.focus()
    }
  })
}

function askJoule() {
  if (!verdict.value) return
  const text = `I submitted code for step ${props.stepNumber} of ${props.slug}. The grader said: ${verdict.value.summary}. Help me understand.`
  ;(window as any).joule?.openWithMessage({ text })
}
</script>

<style scoped>
.cc {
  margin: 1rem 0 1.5rem;
  padding: 1.25rem 1.5rem;
  background: var(--sapList_Background, var(--sapBackgroundColor, #fff));
  border: 1px solid var(--sapList_BorderColor);
  border-radius: 0.5rem;
}

.cc__goal {
  margin: 0 0 0.75rem;
  font-size: 0.9375rem;
  color: var(--sapTextColor);
}

.cc__hints {
  margin: 0 0 0.75rem;
  padding-left: 1.25rem;
  font-size: 0.875rem;
  color: var(--sapContent_LabelColor);
}

.cc__hints li {
  margin-bottom: 0.25rem;
}

.cc__mode-tabs {
  display: inline-flex;
  gap: 0.25rem;
  margin-bottom: 0.75rem;
  padding: 0.125rem;
  background: var(--sapShell_Background, rgba(0, 0, 0, 0.04));
  border: 1px solid var(--sapField_BorderColor, var(--sapList_BorderColor));
  border-radius: 0.375rem;
}

.cc__mode-tab {
  padding: 0.3125rem 0.75rem;
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--sapContent_LabelColor, var(--sapTextColor));
  background: transparent;
  border: none;
  border-radius: 0.25rem;
  cursor: pointer;
}

.cc__mode-tab.is-active {
  color: var(--sapTextColor);
  background: var(--sapList_Background, var(--sapBackgroundColor, #fff));
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.cc__mode-tab:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.cc__textarea {
  display: block;
  width: 100%;
  margin-bottom: 0.75rem;
  padding: 0.5rem 0.75rem;
  font-size: 0.875rem;
  color: var(--sapField_TextColor, var(--sapTextColor));
  background: var(--sapField_Background, var(--sapBackgroundColor, #fff));
  border: 1px solid var(--sapField_BorderColor, var(--sapList_BorderColor));
  border-radius: 0.25rem;
  resize: vertical;
  box-sizing: border-box;
}

.cc__textarea:focus {
  outline: none;
  border-color: var(--sapField_Focus_BorderColor, var(--sapBrandColor, #0070f2));
  box-shadow: 0 0 0 1px var(--sapField_Focus_BorderColor, var(--sapBrandColor, #0070f2));
}

.cc__textarea:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.cc__file-panel {
  margin-bottom: 0.75rem;
}

.cc__file-input {
  display: none;
}

.cc__file-picker {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.75rem;
  background: var(--sapField_Background, var(--sapBackgroundColor, #fff));
  border: 1px dashed var(--sapField_BorderColor, var(--sapList_BorderColor));
  border-radius: 0.25rem;
}

.cc__file-hint {
  font-size: 0.8125rem;
  color: var(--sapContent_LabelColor);
}

.cc__file-selected {
  border: 1px solid var(--sapField_BorderColor, var(--sapList_BorderColor));
  border-radius: 0.25rem;
  overflow: hidden;
}

.cc__file-meta {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 0.75rem;
  background: var(--sapList_HeaderBackground, rgba(0, 0, 0, 0.03));
  border-bottom: 1px solid var(--sapField_BorderColor, var(--sapList_BorderColor));
  flex-wrap: wrap;
}

.cc__file-name {
  font-family: monospace;
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--sapTextColor);
}

.cc__file-size {
  font-size: 0.8125rem;
  color: var(--sapContent_LabelColor);
}

.cc__file-actions {
  margin-left: auto;
  display: inline-flex;
  gap: 0.25rem;
}

.cc__file-preview {
  margin: 0;
  padding: 0.625rem 0.75rem;
  max-height: 14rem;
  overflow: auto;
  font-family: monospace;
  font-size: 0.8125rem;
  line-height: 1.45;
  color: var(--sapField_TextColor, var(--sapTextColor));
  background: var(--sapField_Background, var(--sapBackgroundColor, #fff));
  white-space: pre-wrap;
  word-break: break-word;
}

.cc__privacy-note {
  margin: 0.5rem 0 0;
  font-size: 0.75rem;
  color: var(--sapContent_LabelColor);
}

.cc__busy {
  display: block;
  margin: 0.5rem 0;
}

.cc__strip {
  display: block;
  margin: 0.75rem 0;
}

.cc__section-title {
  margin: 0.75rem 0 0.25rem;
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--sapTextColor);
}

.cc__list {
  margin: 0 0 0.5rem;
  padding-left: 1.25rem;
  font-size: 0.875rem;
  color: var(--sapTextColor);
}

.cc__list li {
  margin-bottom: 0.25rem;
}

.cc__actions {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin-top: 0.75rem;
  flex-wrap: wrap;
}

.cc__login-link {
  margin-left: 0.5rem;
  color: var(--sapLinkColor, var(--sapBrandColor, #0070f2));
}
</style>
