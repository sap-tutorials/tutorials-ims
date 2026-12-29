<template>
  <div ref="rootEl" class="abap-sb sapUiSmallMargin">
    <div class="abap-sb__header">
      <div>
        <ui5-title level="H3">ABAP Cloud Sandbox</ui5-title>
        <ui5-text class="abap-sb__subtitle">
          Your personal cloud-synced ABAP Cloud workspace shared across the Web Playground and VS Code ADT.
        </ui5-text>
      </div>
      <span
        v-if="loaded && stats.enabled"
        class="abap-sb__status-pill"
        :class="{
          'abap-sb__status-pill--warn': stats.inWarningWindow,
          'abap-sb__status-pill--custom': !stats.inWarningWindow && stats.isCustomized,
        }"
        data-testid="abap-status-pill"
      >
        {{ stats.isCustomized ? 'Customized' : 'Default' }}
      </span>
    </div>

    <!-- Loading state -->
    <div v-if="loading && !loaded" class="abap-sb__loading" data-testid="abap-loading">
      <ui5-text>Loading ABAP Cloud Sandbox…</ui5-text>
    </div>

    <!-- Sign-in required (401 / redirected / HTML login page) -->
    <ui5-message-strip
      v-else-if="requiresAuth"
      design="Information"
      hide-close-button
      data-testid="abap-auth-strip"
    >
      Please sign in to view and manage your ABAP Cloud Sandbox.
    </ui5-message-strip>

    <!-- Initial load failure -->
    <div v-else-if="loadError && !loaded" class="abap-sb__load-error" data-testid="abap-load-error">
      <ui5-message-strip design="Negative" hide-close-button>
        {{ loadError }}
      </ui5-message-strip>
      <ui5-button design="Default" data-testid="abap-retry-btn" @click="loadStats()">
        Retry
      </ui5-button>
    </div>

    <!-- Cloud persistence disabled -->
    <div v-else-if="loaded && !stats.enabled" class="abap-sb__disabled" data-testid="abap-disabled-wrap">
      <ui5-message-strip
        design="Information"
        hide-close-button
        data-testid="abap-disabled-banner"
      >
        ABAP Cloud Sandbox cloud persistence is currently disabled. You can still use the local browser sandbox in the Web Playground.
      </ui5-message-strip>
      <div class="abap-sb__actions">
        <a
          href="/abap-playground/"
          class="abap-sb__playground-link"
          data-testid="abap-open-playground"
        >
          Open in Web Playground →
        </a>
      </div>
    </div>

    <!-- Main UI -->
    <template v-else-if="loaded">
      <!-- Expiry warning strip + inline Keep Sandbox Active button -->
      <div
        v-if="stats.inWarningWindow"
        class="abap-sb__warning-row"
        data-testid="abap-expiry-warning-wrap"
      >
        <ui5-message-strip
          design="Critical"
          hide-close-button
          class="abap-sb__warning-strip"
          data-testid="abap-expiry-warning"
        >
          Your ABAP Cloud Sandbox is scheduled for auto-deletion on
          {{ formatUtcDate(stats.expiresAt) || 'an upcoming date' }} due to inactivity.
          Keep it active to extend expiry.
        </ui5-message-strip>
        <ui5-button
          design="Emphasized"
          icon="accept"
          data-testid="abap-keep-alive-btn"
          :disabled="keepingAlive || resetting || undefined"
          @click="onKeepAlive"
        >
          {{ keepingAlive ? 'Extending…' : 'Keep Sandbox Active' }}
        </ui5-button>
      </div>

      <!-- Inline feedback strip -->
      <div role="alert" aria-live="polite" class="abap-sb__feedback-region">
        <ui5-message-strip
          v-if="feedback"
          :design="feedback.design"
          data-testid="abap-feedback"
          @close="feedback = null"
        >
          {{ feedback.message }}
        </ui5-message-strip>
      </div>

      <!-- Storage Statistics -->
      <section class="abap-sb__card" aria-label="Storage statistics" data-testid="abap-stats-section">
        <ui5-title level="H4" class="abap-sb__section-title">Storage Statistics</ui5-title>

        <div class="abap-sb__bars">
          <div class="abap-sb__bar-item" data-testid="abap-files-stat">
            <div class="abap-sb__bar-header">
              <ui5-label>Files</ui5-label>
              <span class="abap-sb__bar-value" data-testid="abap-files-count">
                {{ stats.fileCount }} / {{ stats.maxFiles }} files
              </span>
            </div>
            <ui5-progress-indicator
              :value="filePercent"
              :display-value="`${stats.fileCount} / ${stats.maxFiles} files`"
              :value-state="fileProgressState"
              accessible-name="Files storage usage"
              data-testid="abap-files-progress"
            ></ui5-progress-indicator>
          </div>

          <div class="abap-sb__bar-item" data-testid="abap-bytes-stat">
            <div class="abap-sb__bar-header">
              <ui5-label>Source Size</ui5-label>
              <span class="abap-sb__bar-value" data-testid="abap-bytes-count">
                {{ formatBytes(stats.rawBytes) }} / {{ formatBytes(stats.maxRawBytes) }}
              </span>
            </div>
            <ui5-progress-indicator
              :value="bytesPercent"
              :display-value="`${formatBytes(stats.rawBytes)} / ${formatBytes(stats.maxRawBytes)}`"
              :value-state="bytesProgressState"
              accessible-name="Source size storage usage"
              data-testid="abap-bytes-progress"
            ></ui5-progress-indicator>
          </div>
        </div>

        <dl class="abap-sb__meta-grid" data-testid="abap-meta-details">
          <div class="abap-sb__meta-item">
            <dt class="abap-sb__meta-label">Last surface</dt>
            <dd class="abap-sb__meta-value" data-testid="abap-meta-surface">
              <span class="abap-sb__chip">{{ formatLastSurface(stats.lastClient) }}</span>
            </dd>
          </div>
          <div class="abap-sb__meta-item">
            <dt class="abap-sb__meta-label">Last active</dt>
            <dd class="abap-sb__meta-value" data-testid="abap-meta-last-active">
              {{ formatUtcDate(stats.lastAccessedAt) || 'Not yet synced' }}
            </dd>
          </div>
          <div class="abap-sb__meta-item">
            <dt class="abap-sb__meta-label">Auto-expiry</dt>
            <dd class="abap-sb__meta-value" data-testid="abap-meta-expiry">
              <template v-if="stats.expiresAt">
                {{ formatUtcDate(stats.expiresAt) }}
                <span
                  v-if="daysRemainingLabel"
                  class="abap-sb__days-remaining"
                  :class="{ 'abap-sb__days-remaining--warn': stats.inWarningWindow }"
                  data-testid="abap-days-remaining"
                >
                  ({{ daysRemainingLabel }})
                </span>
              </template>
              <template v-else>—</template>
            </dd>
          </div>
        </dl>

        <p class="abap-sb__ttl-note" data-testid="abap-ttl-note">
          Educational sandbox — auto-deletes after {{ stats.ttlDays }} days of inactivity.
        </p>
      </section>

      <!-- Stored Objects Table -->
      <section class="abap-sb__objects" aria-label="Stored ABAP objects" data-testid="abap-objects-section">
        <ui5-title level="H4" class="abap-sb__section-title">
          Stored Objects ({{ objects.length }})
        </ui5-title>

        <div v-if="objects.length === 0" class="abap-sb__empty" data-testid="abap-objects-empty">
          <ui5-text>
            No objects stored in your cloud sandbox yet. Open the Web Playground or connect from VS Code ADT to start coding.
          </ui5-text>
        </div>

        <div v-else class="abap-sb__table-wrap">
          <table class="abap-sb__table" data-testid="abap-objects-table">
            <thead>
              <tr>
                <th scope="col">Type</th>
                <th scope="col">Name</th>
                <th scope="col">Status</th>
                <th scope="col" class="abap-sb__col-size">Size</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="obj in objects"
                :key="`${obj.type}-${obj.name}-${obj.file}`"
                class="abap-sb__row"
                :data-object-name="obj.name"
              >
                <td>
                  <span class="abap-sb__type-badge" data-testid="abap-object-type">
                    {{ obj.type || 'ABAP' }}
                  </span>
                </td>
                <td class="abap-sb__object-name" :title="obj.file || obj.name">
                  {{ obj.name }}
                </td>
                <td>
                  <span
                    class="abap-sb__status-badge"
                    :class="obj.active ? 'abap-sb__status-badge--active' : 'abap-sb__status-badge--inactive'"
                    data-testid="abap-object-status"
                  >
                    {{ obj.active ? 'Active' : 'Inactive' }}
                  </span>
                </td>
                <td class="abap-sb__col-size" data-testid="abap-object-size">
                  {{ formatBytes(obj.bytes) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- Action Bar -->
      <div class="abap-sb__footer" data-testid="abap-action-bar">
        <div class="abap-sb__action-group">
          <a
            href="/abap-playground/"
            class="abap-sb__playground-link"
            data-testid="abap-open-playground"
          >
            Open in Web Playground →
          </a>
          <ui5-button
            design="Default"
            icon="download"
            data-testid="abap-download-zip-btn"
            :disabled="downloading || resetting || undefined"
            @click="onDownloadZip"
          >
            {{ downloading ? 'Preparing .zip…' : 'Download abapGit .zip' }}
          </ui5-button>
        </div>

        <ui5-button
          design="Negative"
          icon="delete"
          data-testid="abap-reset-btn"
          :disabled="resetting || keepingAlive || undefined"
          @click="openResetDialog"
        >
          Reset Sandbox to Default
        </ui5-button>
      </div>
    </template>

    <!-- Reset Sandbox confirmation modal — driven imperatively via .open (NO :open attr) -->
    <ui5-dialog
      ref="resetDialogRef"
      header-text="Reset ABAP Cloud Sandbox?"
      data-testid="abap-reset-dialog"
      @close="onResetDialogClose"
    >
      <div class="abap-sb__dialog-body">
        <ui5-text>
          This will replace all {{ stats.fileCount }} stored
          {{ stats.fileCount === 1 ? 'file' : 'files' }} in your cloud sandbox (and clear local Web Playground autosave cache) with the default starter objects. Download an abapGit .zip first if you want to keep your code. This action cannot be undone.
        </ui5-text>
      </div>
      <div slot="footer" class="abap-sb__dialog-footer">
        <ui5-button
          design="Transparent"
          data-testid="abap-reset-cancel"
          :disabled="resetting || undefined"
          @click="closeResetDialog"
        >
          Cancel
        </ui5-button>
        <ui5-button
          design="Negative"
          data-testid="abap-reset-confirm"
          :disabled="resetting || undefined"
          @click="confirmReset"
        >
          {{ resetting ? 'Resetting…' : 'Reset Sandbox' }}
        </ui5-button>
      </div>
    </ui5-dialog>

    <!-- Non-disruptive confirmation toast — driven imperatively via .open -->
    <ui5-toast
      ref="toastRef"
      placement="BottomCenter"
      duration="3000"
      data-testid="abap-toast"
    >
      {{ toastMessage }}
    </ui5-toast>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch, nextTick } from 'vue';
import { csrfFetch, CsrfFetchError } from '@shared/csrf-fetch';
import { buildAbapGitZipBytes, type AbapGitZipFile } from './abapgit-zip';

export interface AbapWorkspaceObject {
  type: string;
  name: string;
  file: string;
  active: boolean;
  bytes: number;
}

export interface AbapWorkspaceStatsResponse {
  enabled: boolean;
  exists: boolean;
  revision: number;
  fileCount: number;
  maxFiles: number;
  rawBytes: number;
  maxRawBytes: number;
  compressedBytes: number;
  isCustomized: boolean;
  lastClient: string | null;
  lastAccessedAt: string | null;
  expiresAt: string | null;
  expiryWarningSentAt: string | null;
  warningDaysBeforeDelete: number;
  ttlDays: number;
  inWarningWindow: boolean;
  objectsJson: string | null;
}

export interface AbapWorkspaceFile extends AbapGitZipFile {
  activeContent?: string;
  inactive?: boolean;
}

export interface AbapWorkspaceResponse {
  enabled: boolean;
  exists: boolean;
  revision: number;
  starterId?: string | null;
  activeFile?: string | null;
  isCustomized: boolean;
  lastClient?: string | null;
  expiresAt?: string | null;
  fileCount: number;
  maxFiles: number;
  rawBytes: number;
  maxRawBytes: number;
  debounceMs?: number;
  filesJson: string | null;
}

const LOCAL_IDB_NAME = 'sap-abap-cloud-playground';
const LOCAL_STORAGE_KEY = 'sap-abap-playground-autosave-v1';

const DEFAULT_STATS: AbapWorkspaceStatsResponse = {
  enabled: true,
  exists: false,
  revision: 0,
  fileCount: 0,
  maxFiles: 50,
  rawBytes: 0,
  maxRawBytes: 512 * 1024,
  compressedBytes: 0,
  isCustomized: false,
  lastClient: null,
  lastAccessedAt: null,
  expiresAt: null,
  expiryWarningSentAt: null,
  warningDaysBeforeDelete: 7,
  ttlDays: 30,
  inWarningWindow: false,
  objectsJson: '[]',
};

const rootEl = ref<HTMLElement | null>(null);
const resetDialogRef = ref<HTMLElement | null>(null);
const toastRef = ref<HTMLElement | null>(null);

const loading = ref(true);
const loaded = ref(false);
const requiresAuth = ref(false);
const loadError = ref<string | null>(null);

const stats = ref<AbapWorkspaceStatsResponse>({ ...DEFAULT_STATS });
const objects = ref<AbapWorkspaceObject[]>([]);

const keepingAlive = ref(false);
const downloading = ref(false);
const resetDialogOpen = ref(false);
const resetting = ref(false);

const feedback = ref<{ design: 'Negative' | 'Information' | 'Positive'; message: string } | null>(null);
const toastMessage = ref('');

let loadSeq = 0;

function calcPercent(used: number, max: number): number {
  if (!Number.isFinite(max) || max <= 0) return 0;
  if (!Number.isFinite(used) || used <= 0) return 0;
  return Math.min(100, Math.round((used / max) * 100));
}

function progressStateFor(pct: number): 'None' | 'Critical' | 'Negative' {
  if (pct >= 95) return 'Negative';
  if (pct >= 80) return 'Critical';
  return 'None';
}

const filePercent = computed(() => calcPercent(stats.value.fileCount, stats.value.maxFiles));
const bytesPercent = computed(() => calcPercent(stats.value.rawBytes, stats.value.maxRawBytes));
const fileProgressState = computed(() => progressStateFor(filePercent.value));
const bytesProgressState = computed(() => progressStateFor(bytesPercent.value));
const daysRemainingLabel = computed(() => formatDaysRemaining(stats.value.expiresAt));

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return `${kb >= 100 ? Math.round(kb) : Number(kb.toFixed(1))} KB`;
  }
  const mb = bytes / (1024 * 1024);
  return `${mb >= 100 ? Math.round(mb) : Number(mb.toFixed(2))} MB`;
}

function formatUtcDate(iso?: string | null): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const formatted = new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(d);
    return `${formatted} UTC`;
  } catch {
    return '';
  }
}

function formatDaysRemaining(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diffMs = d.getTime() - Date.now();
  if (diffMs <= 0) return 'Expired';
  const days = Math.ceil(diffMs / 86_400_000);
  return days === 1 ? '1 day remaining' : `${days} days remaining`;
}

function formatLastSurface(lastClient?: string | null): string {
  const norm = (lastClient || '').trim().toLowerCase();
  if (!norm || norm === 'default' || norm === 'seed' || norm === 'starter') {
    return 'Default';
  }
  if (norm === 'vscode' || norm === 'vscode-adt' || norm === 'adt' || norm === 'vs_code' || norm === 'vs-code') {
    return 'VS Code ADT';
  }
  if (norm === 'web' || norm === 'web-playground' || norm === 'playground' || norm === 'browser') {
    return 'Web Playground';
  }
  return lastClient!.trim();
}

function unwrapOData<T>(payload: any): T {
  if (payload && typeof payload === 'object') {
    if ('d' in payload && payload.d && typeof payload.d === 'object') {
      return payload.d as T;
    }
    if (
      'value' in payload &&
      payload.value &&
      typeof payload.value === 'object' &&
      !Array.isArray(payload.value) &&
      !('enabled' in payload) &&
      !('ok' in payload)
    ) {
      return payload.value as T;
    }
  }
  return payload as T;
}

function parseJsonArray<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function isUnauthenticatedResponse(res: Response | any): boolean {
  if (!res) return false;
  if (res.status === 401 || res.redirected) return true;
  if (!res.ok) return false;
  const ct = (res.headers?.get?.('content-type') || '').toLowerCase();
  return !ct.includes('application/json');
}

function getResetDialogEl(): (HTMLElement & { open?: boolean }) | null {
  if (resetDialogRef.value) {
    return resetDialogRef.value as HTMLElement & { open?: boolean };
  }
  const fromRoot = rootEl.value?.querySelector('ui5-dialog');
  return (fromRoot as (HTMLElement & { open?: boolean }) | null) ?? null;
}

function showToast(message: string) {
  toastMessage.value = message;
  void nextTick(() => {
    const el = toastRef.value as (HTMLElement & { open?: boolean; show?: () => void }) | null;
    if (!el) return;
    if (typeof el.show === 'function') {
      el.show();
    } else {
      el.open = false;
      el.open = true;
    }
  });
}

function markUnauthenticated() {
  requiresAuth.value = true;
  loaded.value = false;
  loadError.value = null;
  feedback.value = null;
  closeResetDialog();
}

function applyStats(raw: AbapWorkspaceStatsResponse) {
  const data = unwrapOData<Partial<AbapWorkspaceStatsResponse>>(raw) || {};
  stats.value = {
    enabled: data.enabled !== false,
    exists: Boolean(data.exists),
    revision: typeof data.revision === 'number' ? data.revision : 0,
    fileCount: typeof data.fileCount === 'number' ? data.fileCount : 0,
    maxFiles: typeof data.maxFiles === 'number' && data.maxFiles > 0 ? data.maxFiles : DEFAULT_STATS.maxFiles,
    rawBytes: typeof data.rawBytes === 'number' ? data.rawBytes : 0,
    maxRawBytes: typeof data.maxRawBytes === 'number' && data.maxRawBytes > 0 ? data.maxRawBytes : DEFAULT_STATS.maxRawBytes,
    compressedBytes: typeof data.compressedBytes === 'number' ? data.compressedBytes : 0,
    isCustomized: Boolean(data.isCustomized),
    lastClient: typeof data.lastClient === 'string' ? data.lastClient : null,
    lastAccessedAt: typeof data.lastAccessedAt === 'string' ? data.lastAccessedAt : null,
    expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : null,
    expiryWarningSentAt: typeof data.expiryWarningSentAt === 'string' ? data.expiryWarningSentAt : null,
    warningDaysBeforeDelete: typeof data.warningDaysBeforeDelete === 'number' ? data.warningDaysBeforeDelete : DEFAULT_STATS.warningDaysBeforeDelete,
    ttlDays: typeof data.ttlDays === 'number' && data.ttlDays > 0 ? data.ttlDays : DEFAULT_STATS.ttlDays,
    inWarningWindow: Boolean(data.inWarningWindow),
    objectsJson: typeof data.objectsJson === 'string' ? data.objectsJson : null,
  };
  objects.value = parseJsonArray<AbapWorkspaceObject>(data.objectsJson);
  loaded.value = true;
  requiresAuth.value = false;
  loadError.value = null;
}

async function loadStats(opts: { silent?: boolean } = {}) {
  const seq = ++loadSeq;
  if (!opts.silent) {
    loading.value = true;
    loadError.value = null;
    requiresAuth.value = false;
  }
  try {
    const res = await fetch('/api/getMyAbapWorkspaceStats()', {
      headers: { Accept: 'application/json' },
      credentials: 'include',
    });
    if (seq !== loadSeq) return;
    if (isUnauthenticatedResponse(res)) {
      markUnauthenticated();
      return;
    }
    if (!res.ok) {
      const msg = res.status === 503
        ? 'ABAP Cloud Sandbox is currently unavailable.'
        : 'Could not load ABAP Cloud Sandbox statistics. Please try again.';
      if (!loaded.value) {
        loadError.value = msg;
      } else {
        feedback.value = { design: 'Negative', message: msg };
      }
      return;
    }
    const data = (await res.json()) as AbapWorkspaceStatsResponse;
    if (seq !== loadSeq) return;
    applyStats(data);
  } catch {
    if (seq !== loadSeq) return;
    const msg = 'Could not load ABAP Cloud Sandbox statistics. Please try again.';
    if (!loaded.value) {
      loadError.value = msg;
    } else {
      feedback.value = { design: 'Negative', message: msg };
    }
  } finally {
    if (seq === loadSeq) {
      loading.value = false;
    }
  }
}

async function onKeepAlive() {
  if (keepingAlive.value || resetting.value) return;
  keepingAlive.value = true;
  feedback.value = null;
  try {
    const res = await csrfFetch('/api/keepAliveMyAbapWorkspace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'include',
      body: '{}',
    });
    if (isUnauthenticatedResponse(res)) {
      markUnauthenticated();
      return;
    }
    if (!res.ok) {
      feedback.value = {
        design: 'Negative',
        message: 'Could not extend ABAP Cloud Sandbox expiry. Please try again.',
      };
      return;
    }
    await loadStats({ silent: true });
    feedback.value = {
      design: 'Positive',
      message: stats.value.expiresAt
        ? `Sandbox kept active — auto-expiry extended to ${formatUtcDate(stats.value.expiresAt)}.`
        : 'Sandbox expiry extended.',
    };
    showToast('Sandbox kept active.');
  } catch (err) {
    if (err instanceof CsrfFetchError && isUnauthenticatedResponse(err.response)) {
      markUnauthenticated();
      return;
    }
    feedback.value = {
      design: 'Negative',
      message: 'Could not extend ABAP Cloud Sandbox expiry. Please try again.',
    };
  } finally {
    keepingAlive.value = false;
  }
}

async function onDownloadZip() {
  if (downloading.value || resetting.value) return;
  downloading.value = true;
  feedback.value = null;
  try {
    const res = await fetch('/api/getMyAbapWorkspace()', {
      headers: { Accept: 'application/json' },
      credentials: 'include',
    });
    if (isUnauthenticatedResponse(res)) {
      markUnauthenticated();
      return;
    }
    if (!res.ok) {
      feedback.value = {
        design: 'Negative',
        message: 'Could not download ABAP Cloud Sandbox workspace. Please try again.',
      };
      return;
    }
    const raw = await res.json();
    const workspace = unwrapOData<AbapWorkspaceResponse>(raw);
    const files = parseJsonArray<AbapWorkspaceFile>(workspace?.filesJson);
    if (files.length === 0) {
      feedback.value = {
        design: 'Information',
        message: 'Your ABAP Cloud Sandbox has no files to export yet.',
      };
      return;
    }

    const zipBytes = buildAbapGitZipBytes(files);
    const blob = new Blob([zipBytes as BlobPart], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = 'abap-cloud-sandbox.zip';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      // Defer revocation so the browser's async download stream can read the Blob URL.
      setTimeout(() => URL.revokeObjectURL(url), 0);
    }
    showToast('Downloaded abapGit .zip.');
  } catch {
    feedback.value = {
      design: 'Negative',
      message: 'Could not download ABAP Cloud Sandbox workspace. Please try again.',
    };
  } finally {
    downloading.value = false;
  }
}

function clearLocalPlaygroundCaches(): void {
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.removeItem === 'function') {
      localStorage.removeItem(LOCAL_STORAGE_KEY);
    }
  } catch {
    /* best-effort localStorage cleanup */
  }
  try {
    if (typeof indexedDB !== 'undefined' && typeof indexedDB.deleteDatabase === 'function') {
      const req = indexedDB.deleteDatabase(LOCAL_IDB_NAME);
      if (req) {
        req.onerror = () => {};
        req.onblocked = () => {};
      }
    }
  } catch {
    /* best-effort IndexedDB cleanup */
  }
}

function openResetDialog() {
  if (resetting.value || keepingAlive.value) return;
  resetDialogOpen.value = true;
  const dlg = getResetDialogEl();
  if (dlg) dlg.open = true;
}

function closeResetDialog() {
  resetDialogOpen.value = false;
  const dlg = getResetDialogEl();
  if (dlg) dlg.open = false;
}

function onResetDialogClose() {
  resetDialogOpen.value = false;
}

async function confirmReset() {
  if (resetting.value) return;
  resetting.value = true;
  feedback.value = null;
  try {
    const res = await csrfFetch('/api/resetMyAbapWorkspace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'include',
      body: '{}',
    });
    if (isUnauthenticatedResponse(res)) {
      markUnauthenticated();
      return;
    }
    if (!res.ok) {
      closeResetDialog();
      feedback.value = {
        design: 'Negative',
        message: 'Could not reset ABAP Cloud Sandbox. Please try again.',
      };
      return;
    }
    closeResetDialog();
    clearLocalPlaygroundCaches();
    await loadStats({ silent: true });
    feedback.value = {
      design: 'Positive',
      message: 'ABAP Cloud Sandbox reset to default.',
    };
    showToast('ABAP Cloud Sandbox reset to default.');
  } catch (err) {
    closeResetDialog();
    if (err instanceof CsrfFetchError && isUnauthenticatedResponse(err.response)) {
      markUnauthenticated();
      return;
    }
    feedback.value = {
      design: 'Negative',
      message: 'Could not reset ABAP Cloud Sandbox. Please try again.',
    };
  } finally {
    resetting.value = false;
  }
}

watch(resetDialogOpen, (open) => {
  const dlg = getResetDialogEl();
  if (dlg) dlg.open = open;
});

onMounted(async () => {
  const dlg = getResetDialogEl();
  if (dlg) dlg.open = false;
  await loadStats();
});

defineExpose({
  loading,
  loaded,
  requiresAuth,
  loadError,
  stats,
  objects,
  filePercent,
  bytesPercent,
  keepingAlive,
  downloading,
  resetDialogOpen,
  resetting,
  feedback,
  toastMessage,
  loadStats,
  onKeepAlive,
  onDownloadZip,
  openResetDialog,
  closeResetDialog,
  confirmReset,
  formatBytes,
  formatUtcDate,
  formatLastSurface,
});
</script>

<style scoped>
.abap-sb {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.abap-sb__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
}

.abap-sb__subtitle {
  display: block;
  margin-top: 0.25rem;
  color: var(--sapContent_LabelColor, #556b82);
}

.abap-sb__status-pill {
  display: inline-flex;
  align-items: center;
  padding: 0.2rem 0.65rem;
  border-radius: 999px;
  font-size: 0.8rem;
  font-weight: 600;
  white-space: nowrap;
  background: var(--sapNeutralBackground, #eff1f2);
  color: var(--sapNeutralTextColor, #475e75);
  border: 1px solid var(--sapNeutralBorderColor, #a9b4be);
}

.abap-sb__status-pill--custom {
  background: var(--sapInformationBackground, #e5f2ff);
  color: var(--sapInformativeTextColor, #0070f2);
  border-color: var(--sapInformationBorderColor, #1b90ff);
}

.abap-sb__status-pill--warn {
  background: var(--sapWarningBackground, #fff8d6);
  color: var(--sapCriticalTextColor, #a93e00);
  border-color: var(--sapWarningBorderColor, #e76500);
}

.abap-sb__load-error,
.abap-sb__disabled {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.75rem;
}

.abap-sb__warning-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
}

.abap-sb__warning-strip {
  flex: 1 1 20rem;
}

.abap-sb__feedback-region:empty {
  display: none;
}

.abap-sb__card {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
  padding: 0.85rem 1rem;
  border: 1px solid var(--sapList_BorderColor, #d9e0e7);
  border-radius: 0.5rem;
  background: var(--sapList_Background, #ffffff);
}

.abap-sb__section-title {
  margin: 0;
}

.abap-sb__bars {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
  gap: 1rem;
}

.abap-sb__bar-item {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.abap-sb__bar-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
}

.abap-sb__bar-value {
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--sapTextColor, #1d2d3e);
}

.abap-sb__meta-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
  gap: 0.75rem;
  margin: 0;
  padding-top: 0.5rem;
  border-top: 1px solid var(--sapList_BorderColor, #d9e0e7);
}

.abap-sb__meta-item {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}

.abap-sb__meta-label {
  font-size: 0.78rem;
  color: var(--sapContent_LabelColor, #556b82);
  margin: 0;
}

.abap-sb__meta-value {
  font-size: 0.88rem;
  font-weight: 500;
  color: var(--sapTextColor, #1d2d3e);
  margin: 0;
}

.abap-sb__chip {
  display: inline-block;
  padding: 0.08rem 0.45rem;
  border-radius: 0.25rem;
  font-size: 0.78rem;
  font-weight: 600;
  background: var(--sapInformationBackground, #e5f2ff);
  color: var(--sapInformativeTextColor, #0070f2);
}

.abap-sb__days-remaining {
  color: var(--sapContent_LabelColor, #556b82);
  font-weight: 400;
}

.abap-sb__days-remaining--warn {
  color: var(--sapCriticalTextColor, #a93e00);
  font-weight: 600;
}

.abap-sb__ttl-note {
  margin: 0;
  font-size: 0.8rem;
  color: var(--sapContent_LabelColor, #556b82);
}

.abap-sb__objects {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.abap-sb__empty {
  padding: 1rem;
  border: 1px dashed var(--sapList_BorderColor, #d9e0e7);
  border-radius: 0.5rem;
  color: var(--sapContent_LabelColor, #556b82);
}

.abap-sb__table-wrap {
  overflow-x: auto;
  border: 1px solid var(--sapList_BorderColor, #d9e0e7);
  border-radius: 0.5rem;
  background: var(--sapList_Background, #ffffff);
}

.abap-sb__table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.88rem;
  color: var(--sapTextColor, #1d2d3e);
}

.abap-sb__table th,
.abap-sb__table td {
  padding: 0.55rem 0.75rem;
  text-align: left;
  border-bottom: 1px solid var(--sapList_BorderColor, #d9e0e7);
}

.abap-sb__table thead th {
  font-size: 0.78rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.02em;
  color: var(--sapContent_LabelColor, #556b82);
  background: var(--sapList_HeaderBackground, #f5f6f7);
}

.abap-sb__table tbody tr:last-child td {
  border-bottom: none;
}

.abap-sb__col-size {
  text-align: right;
  white-space: nowrap;
}

.abap-sb__type-badge {
  display: inline-block;
  padding: 0.1rem 0.45rem;
  border-radius: 0.25rem;
  font-family: var(--sapFontFamilyMono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 0.75rem;
  font-weight: 600;
  background: var(--sapNeutralBackground, #eff1f2);
  color: var(--sapNeutralTextColor, #475e75);
}

.abap-sb__object-name {
  font-family: var(--sapFontFamilyMono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 0.84rem;
  word-break: break-word;
}

.abap-sb__status-badge {
  display: inline-block;
  padding: 0.1rem 0.45rem;
  border-radius: 0.25rem;
  font-size: 0.75rem;
  font-weight: 600;
}

.abap-sb__status-badge--active {
  background: var(--sapPositiveBackground, #f0faf4);
  color: var(--sapPositiveTextColor, #256f3a);
}

.abap-sb__status-badge--inactive {
  background: var(--sapWarningBackground, #fff8d6);
  color: var(--sapCriticalTextColor, #a93e00);
}

.abap-sb__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
  padding-top: 0.5rem;
  border-top: 1px solid var(--sapList_BorderColor, #d9e0e7);
}

.abap-sb__action-group,
.abap-sb__actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.abap-sb__playground-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 2.25rem;
  padding: 0 0.85rem;
  border-radius: 0.5rem;
  font-size: 0.875rem;
  font-weight: 600;
  text-decoration: none;
  background: var(--sapButton_Emphasized_Background, #0070f2);
  color: var(--sapButton_Emphasized_TextColor, #ffffff);
  border: 1px solid var(--sapButton_Emphasized_BorderColor, #0070f2);
}

.abap-sb__playground-link:hover {
  background: var(--sapButton_Emphasized_Hover_Background, #0064d9);
  border-color: var(--sapButton_Emphasized_Hover_BorderColor, #0064d9);
  text-decoration: none;
}

.abap-sb__playground-link:focus-visible {
  outline: 2px solid var(--sapContent_FocusColor, #0070f2);
  outline-offset: 2px;
}

.abap-sb__dialog-body {
  max-width: 28rem;
  padding: 0.5rem 0;
}

.abap-sb__dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  width: 100%;
  padding: 0.5rem 0;
}
</style>
