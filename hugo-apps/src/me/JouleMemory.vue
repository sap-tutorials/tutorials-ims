<template>
  <div ref="rootEl" class="joule-mem sapUiSmallMargin">
    <div class="joule-mem__header">
      <div>
        <ui5-title level="H3">Joule Memory</ui5-title>
        <ui5-text class="joule-mem__subtitle">
          Saved facts about your tech stack, tooling, preferences, and learning goals used across Joule chat and connected MCP clients. Never store secrets, credentials, or personal identifiers.
        </ui5-text>
      </div>
      <span
        v-if="loaded"
        class="joule-mem__capacity"
        :class="{ 'joule-mem__capacity--warn': isNearCapacity }"
        data-testid="memory-capacity"
      >
        {{ count }} / {{ maxMemories }}
      </span>
    </div>

    <!-- Loading state -->
    <div v-if="loading && !loaded" class="joule-mem__loading" data-testid="memory-loading">
      <ui5-text>Loading Joule Memory…</ui5-text>
    </div>

    <!-- Sign-in required (401) -->
    <ui5-message-strip
      v-else-if="requiresAuth"
      design="Information"
      hide-close-button
      data-testid="memory-auth-strip"
    >
      Please sign in to view and manage your Joule Memory.
    </ui5-message-strip>

    <!-- Initial load failure -->
    <div v-else-if="loadError && !loaded" class="joule-mem__load-error" data-testid="memory-load-error">
      <ui5-message-strip design="Negative" hide-close-button>
        {{ loadError }}
      </ui5-message-strip>
      <ui5-button design="Default" data-testid="memory-retry-btn" @click="loadProfile()">
        Retry
      </ui5-button>
    </div>

    <!-- Main UI -->
    <template v-else-if="loaded">
      <!-- Platform disabled banner (read/export/clear-all still available) -->
      <ui5-message-strip
        v-if="!featureEnabled"
        design="Information"
        hide-close-button
        data-testid="memory-disabled-banner"
      >
        Joule Memory is currently disabled platform-wide. You can still view, export, or clear any existing memories.
      </ui5-message-strip>

      <!-- Settings switches -->
      <section class="joule-mem__settings" aria-label="Joule Memory settings">
        <div class="joule-mem__switch-row">
          <div class="joule-mem__switch-text">
            <ui5-label for="me-memory-enabled-switch">Enable Joule Memory</ui5-label>
            <span class="joule-mem__hint">
              Allow Joule to recall your saved profile facts and process explicit "Remember…" / "Forget…" commands.
            </span>
          </div>
          <ui5-switch
            id="me-memory-enabled-switch"
            ref="memoryEnabledSwitchRef"
            data-testid="memory-enabled-switch"
            :checked="memoryEnabled || undefined"
            :disabled="!featureEnabled || savingSettings || undefined"
            accessible-name="Enable Joule Memory"
            @change="onToggleMemoryEnabled"
          ></ui5-switch>
        </div>

        <div class="joule-mem__switch-row">
          <div class="joule-mem__switch-text">
            <ui5-label for="me-memory-autocapture-switch">Auto-save durable preferences from chat (Opt-in)</ui5-label>
            <span class="joule-mem__hint" data-testid="memory-settings-helper">
              {{ autoCaptureHelperText }}
            </span>
          </div>
          <ui5-switch
            id="me-memory-autocapture-switch"
            ref="autoCaptureSwitchRef"
            data-testid="memory-autocapture-switch"
            :checked="autoCaptureEnabled || undefined"
            :disabled="autoCaptureDisabled || undefined"
            accessible-name="Auto-save durable preferences from chat (Opt-in)"
            @change="onToggleAutoCapture"
          ></ui5-switch>
        </div>
      </section>

      <!-- Inline feedback strip -->
      <div role="alert" aria-live="polite" class="joule-mem__feedback-region">
        <ui5-message-strip
          v-if="feedback"
          :design="feedback.design"
          data-testid="memory-feedback"
          @close="feedback = null"
        >
          {{ feedback.message }}
        </ui5-message-strip>
      </div>

      <!-- Add Memory form -->
      <form class="joule-mem__add-form" autocomplete="off" @submit.prevent="onAddMemory">
        <!-- Imperative .value binding on <ui5-select> (never :selected on <ui5-option>) -->
        <ui5-select
          id="me-memory-add-category"
          ref="addCategoryRef"
          class="joule-mem__select"
          accessible-name="Memory category"
          data-testid="memory-add-category"
          :disabled="!canWrite || adding || undefined"
          @change="onAddCategoryChange"
        >
          <ui5-option
            v-for="cat in MEMORY_CATEGORIES"
            :key="cat.key"
            :value="cat.key"
          >{{ cat.label }}</ui5-option>
        </ui5-select>

        <ui5-input
          id="me-memory-add-input"
          class="joule-mem__input"
          :value="newContent"
          :maxlength="240"
          placeholder="e.g., Uses CAP with TypeScript on macOS"
          accessible-name="Memory content"
          data-testid="memory-add-input"
          :disabled="!canWrite || adding || undefined"
          @input="onAddInput"
          @keydown.enter.prevent="onAddMemory"
        ></ui5-input>

        <ui5-button
          design="Emphasized"
          icon="add"
          data-testid="memory-add-btn"
          :disabled="!canWrite || adding || !newContent.trim() || undefined"
          @click="onAddMemory"
        >
          {{ adding ? 'Adding…' : 'Add' }}
        </ui5-button>
      </form>

      <!-- Category filter -->
      <div class="joule-mem__filter-bar">
        <ui5-segmented-button
          ref="filterSegRef"
          accessible-name="Filter memories by category"
          data-testid="memory-category-filter"
          @selection-change="onFilterChange"
        >
          <ui5-segmented-button-item
            data-category="all"
            :selected="selectedCategory === 'all' || undefined"
          >All</ui5-segmented-button-item>
          <ui5-segmented-button-item
            v-for="cat in MEMORY_CATEGORIES"
            :key="cat.key"
            :data-category="cat.key"
            :selected="selectedCategory === cat.key || undefined"
          >{{ cat.label }}</ui5-segmented-button-item>
        </ui5-segmented-button>
      </div>

      <!-- Grouped memory list -->
      <div v-if="items.length === 0" class="joule-mem__empty" data-testid="memory-empty">
        <ui5-text>
          No memories saved yet. Ask Joule to remember your tech stack, tools, or preferences — or add one above.
        </ui5-text>
      </div>
      <div v-else-if="visibleGroups.length === 0" class="joule-mem__empty" data-testid="memory-empty-filtered">
        <ui5-text>No memories saved in this category.</ui5-text>
      </div>
      <div v-else class="joule-mem__groups" data-testid="memory-groups">
        <section
          v-for="group in visibleGroups"
          :key="group.key"
          class="joule-mem__group"
          :data-memory-category="group.key"
        >
          <ui5-title level="H4" class="joule-mem__group-title">
            {{ group.label }} ({{ group.items.length }})
          </ui5-title>
          <ul class="joule-mem__list">
            <li
              v-for="item in group.items"
              :key="item.ID"
              class="joule-mem__item"
              :data-memory-id="item.ID"
            >
              <!-- Inline edit mode -->
              <form
                v-if="editingId === item.ID"
                class="joule-mem__edit-form"
                autocomplete="off"
                @submit.prevent="onSaveEdit(item)"
              >
                <ui5-select
                  ref="editCategoryRef"
                  class="joule-mem__select"
                  accessible-name="Edit memory category"
                  data-testid="memory-edit-category"
                  :disabled="savingEdit || undefined"
                  @change="onEditCategoryChange"
                >
                  <ui5-option
                    v-for="cat in MEMORY_CATEGORIES"
                    :key="cat.key"
                    :value="cat.key"
                  >{{ cat.label }}</ui5-option>
                </ui5-select>

                <ui5-input
                  class="joule-mem__input"
                  :value="editContent"
                  :maxlength="240"
                  accessible-name="Edit memory content"
                  data-testid="memory-edit-input"
                  :disabled="savingEdit || undefined"
                  @input="onEditInput"
                  @keydown.enter.prevent="onSaveEdit(item)"
                  @keydown.escape="cancelEdit"
                ></ui5-input>

                <div class="joule-mem__edit-actions">
                  <ui5-button
                    design="Emphasized"
                    data-testid="memory-edit-save"
                    :disabled="savingEdit || !editContent.trim() || undefined"
                    @click="onSaveEdit(item)"
                  >
                    {{ savingEdit ? 'Saving…' : 'Save' }}
                  </ui5-button>
                  <ui5-button
                    design="Transparent"
                    data-testid="memory-edit-cancel"
                    :disabled="savingEdit || undefined"
                    @click="cancelEdit"
                  >
                    Cancel
                  </ui5-button>
                </div>
              </form>

              <!-- Read mode -->
              <template v-else>
                <p class="joule-mem__content">{{ item.content }}</p>
                <div class="joule-mem__item-footer">
                  <div class="joule-mem__meta">
                    <span
                      class="joule-mem__source"
                      :class="`joule-mem__source--${safeSourceClass(item.source)}`"
                      data-testid="memory-source-badge"
                    >
                      {{ sourceLabel(item.source) }}
                    </span>
                    <span v-if="formatMemoryDate(item.modifiedAt || item.createdAt)" class="joule-mem__date">
                      {{ formatMemoryDate(item.modifiedAt || item.createdAt) }}
                    </span>
                    <a
                      v-if="isSafeConceptSlug(item.conceptSlug)"
                      class="joule-mem__concept"
                      :href="`/concepts/${item.conceptSlug}/`"
                      data-testid="memory-concept-link"
                    >
                      {{ item.conceptName || item.conceptSlug }}
                    </a>
                  </div>
                  <div class="joule-mem__row-actions">
                    <ui5-button
                      design="Transparent"
                      icon="edit"
                      :data-testid="`memory-edit-${item.ID}`"
                      :disabled="!canWrite || deletingId === item.ID || undefined"
                      @click="startEdit(item)"
                    >
                      Edit
                    </ui5-button>
                    <ui5-button
                      design="Transparent"
                      icon="delete"
                      :data-testid="`memory-delete-${item.ID}`"
                      :disabled="!canWrite || deletingId === item.ID || undefined"
                      @click="onDeleteMemory(item)"
                    >
                      {{ deletingId === item.ID ? 'Deleting…' : 'Delete' }}
                    </ui5-button>
                  </div>
                </div>
              </template>
            </li>
          </ul>
        </section>
      </div>

      <!-- Footer: Export & Clear All -->
      <div class="joule-mem__footer">
        <div class="joule-mem__export-group">
          <ui5-button
            design="Default"
            icon="download"
            data-testid="memory-export-json"
            :disabled="exporting !== null || undefined"
            @click="onExport('json')"
          >
            {{ exporting === 'json' ? 'Exporting…' : 'Export JSON' }}
          </ui5-button>
          <ui5-button
            design="Default"
            icon="download"
            data-testid="memory-export-markdown"
            :disabled="exporting !== null || undefined"
            @click="onExport('markdown')"
          >
            {{ exporting === 'markdown' ? 'Exporting…' : 'Export Markdown' }}
          </ui5-button>
        </div>

        <ui5-button
          design="Negative"
          icon="delete"
          data-testid="memory-clear-all-btn"
          :disabled="count === 0 || clearingAll || undefined"
          @click="openClearDialog"
        >
          Clear All Memories
        </ui5-button>
      </div>
    </template>

    <!-- Clear All confirmation modal — driven imperatively via .open (NO :open attr) -->
    <ui5-dialog
      ref="clearDialogRef"
      header-text="Clear all Joule memories?"
      data-testid="memory-clear-dialog"
      @close="onClearDialogClose"
    >
      <div class="joule-mem__dialog-body">
        <ui5-text>
          This will permanently delete all {{ count }} saved
          {{ count === 1 ? 'memory' : 'memories' }} from your Joule profile across chat and connected MCP clients. This action cannot be undone.
        </ui5-text>
      </div>
      <div slot="footer" class="joule-mem__dialog-footer">
        <ui5-button
          design="Transparent"
          data-testid="memory-clear-cancel"
          :disabled="clearingAll || undefined"
          @click="closeClearDialog"
        >
          Cancel
        </ui5-button>
        <ui5-button
          design="Negative"
          data-testid="memory-clear-confirm"
          :disabled="clearingAll || undefined"
          @click="confirmClearAll"
        >
          {{ clearingAll ? 'Clearing…' : 'Clear All' }}
        </ui5-button>
      </div>
    </ui5-dialog>

    <!-- Non-disruptive confirmation toast — driven imperatively via .open -->
    <ui5-toast
      ref="toastRef"
      placement="BottomCenter"
      duration="3000"
      data-testid="memory-toast"
    >
      {{ toastMessage }}
    </ui5-toast>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue';
import { csrfFetch, CsrfFetchError } from '@shared/csrf-fetch';

export type MemoryCategoryKey =
  | 'tech_stack'
  | 'environment_tooling'
  | 'response_preferences'
  | 'learning_goals';

export interface MemoryItem {
  ID: string;
  category: MemoryCategoryKey;
  content: string;
  source: string;
  revision?: number;
  createdAt?: string | null;
  modifiedAt?: string | null;
  conceptSlug?: string | null;
  conceptName?: string | null;
}

export interface MemoryProfileResponse {
  featureEnabled: boolean;
  implicitCaptureAvailable?: boolean;
  memoryEnabled: boolean;
  autoCaptureEnabled: boolean;
  maxMemories: number;
  count: number;
  items: MemoryItem[];
}

const MEMORY_CATEGORIES: ReadonlyArray<{ key: MemoryCategoryKey; label: string }> = [
  { key: 'tech_stack', label: 'Tech Stack' },
  { key: 'environment_tooling', label: 'Tooling & Environment' },
  { key: 'response_preferences', label: 'Preferences' },
  { key: 'learning_goals', label: 'Learning Goals' },
];

const MEMORY_SOURCE_LABELS: Record<string, string> = {
  chat_explicit: 'Chat',
  chat_implicit: 'Auto',
  manual: 'Manual',
  mcp: 'MCP',
};

const SAFE_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/i;

const rootEl = ref<HTMLElement | null>(null);
const memoryEnabledSwitchRef = ref<HTMLElement | null>(null);
const autoCaptureSwitchRef = ref<HTMLElement | null>(null);
const addCategoryRef = ref<HTMLElement | null>(null);
const editCategoryRef = ref<HTMLElement | HTMLElement[] | null>(null);
const filterSegRef = ref<HTMLElement | null>(null);
const clearDialogRef = ref<HTMLElement | null>(null);
const toastRef = ref<HTMLElement | null>(null);

const loading = ref(true);
const loaded = ref(false);
const requiresAuth = ref(false);
const loadError = ref<string | null>(null);

const featureEnabled = ref(true);
const implicitCaptureAvailable = ref(true);
const memoryEnabled = ref(true);
const autoCaptureEnabled = ref(false);
const maxMemories = ref(100);
const count = ref(0);
const items = ref<MemoryItem[]>([]);

const savingSettings = ref(false);
const adding = ref(false);
const newCategory = ref<MemoryCategoryKey>('tech_stack');
const newContent = ref('');

const selectedCategory = ref<'all' | MemoryCategoryKey>('all');

const editingId = ref<string | null>(null);
const editCategory = ref<MemoryCategoryKey>('tech_stack');
const editContent = ref('');
const savingEdit = ref(false);
const deletingId = ref<string | null>(null);

const exporting = ref<'json' | 'markdown' | null>(null);
const clearDialogOpen = ref(false);
const clearingAll = ref(false);

const feedback = ref<{ design: 'Negative' | 'Information' | 'Positive'; message: string } | null>(null);
const toastMessage = ref('');

let loadSeq = 0;
let memoryChannel: BroadcastChannel | null = null;

const canWrite = computed(() => featureEnabled.value);
const isNearCapacity = computed(() => count.value >= Math.ceil(maxMemories.value * 0.9));
const autoCaptureDisabled = computed(
  () => !featureEnabled.value || savingSettings.value || !memoryEnabled.value || !implicitCaptureAvailable.value
);

const autoCaptureHelperText = computed(() => {
  if (!implicitCaptureAvailable.value) {
    return 'Auto-save from chat is currently unavailable platform-wide. Explicit "Remember…" commands still work when Joule Memory is enabled.';
  }
  if (!memoryEnabled.value) {
    return 'Joule Memory is paused. Enable it above to use saved memories and explicit "Remember…" commands.';
  }
  return 'Off by default. Explicit "Remember…" and "Forget…" commands always work when Joule Memory is enabled.';
});

const visibleGroups = computed(() => {
  const activeCats = selectedCategory.value === 'all'
    ? MEMORY_CATEGORIES
    : MEMORY_CATEGORIES.filter((c) => c.key === selectedCategory.value);

  return activeCats
    .map((cat) => ({
      key: cat.key,
      label: cat.label,
      items: items.value.filter((it) => it && it.category === cat.key),
    }))
    .filter((g) => g.items.length > 0);
});

function isSafeConceptSlug(slug: unknown): slug is string {
  return typeof slug === 'string' && SAFE_SLUG_RE.test(slug);
}

function sourceLabel(src: unknown): string {
  if (typeof src === 'string' && src in MEMORY_SOURCE_LABELS) {
    return MEMORY_SOURCE_LABELS[src];
  }
  return 'Manual';
}

function safeSourceClass(src: unknown): string {
  return typeof src === 'string' ? src.replace(/[^a-z0-9_-]/gi, '') : 'manual';
}

function formatMemoryDate(iso?: string | null): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const opts: Intl.DateTimeFormatOptions = d.getFullYear() === now.getFullYear()
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' };
    return d.toLocaleDateString('en-US', opts);
  } catch {
    return '';
  }
}

function syncSelectValue(el: HTMLElement | HTMLElement[] | null, value: string) {
  const target = Array.isArray(el) ? el[0] : el;
  if (target) (target as any).value = value;
}

function syncSwitches() {
  if (memoryEnabledSwitchRef.value) {
    (memoryEnabledSwitchRef.value as any).checked = memoryEnabled.value;
  }
  if (autoCaptureSwitchRef.value) {
    (autoCaptureSwitchRef.value as any).checked = autoCaptureEnabled.value;
  }
}

function getClearDialogEl(): (HTMLElement & { open?: boolean }) | null {
  if (clearDialogRef.value) {
    return clearDialogRef.value as HTMLElement & { open?: boolean };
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

function broadcastMemoryChanged() {
  if (!memoryChannel) return;
  try {
    memoryChannel.postMessage({ type: 'memory-changed' });
  } catch {
    /* ignore */
  }
}

function isUnauthenticatedResponse(res: Response | any): boolean {
  if (!res) return false;
  if (res.status === 401 || res.redirected) return true;
  if (!res.ok) return false;
  const ct = (res.headers?.get?.('content-type') || '').toLowerCase();
  return !ct.includes('application/json');
}

function markUnauthenticated() {
  requiresAuth.value = true;
  loaded.value = false;
  loadError.value = null;
  editingId.value = null;
  feedback.value = null;
  closeClearDialog();
}

function applyProfile(data: MemoryProfileResponse) {
  featureEnabled.value = Boolean(data.featureEnabled);
  implicitCaptureAvailable.value = data.implicitCaptureAvailable !== false;
  memoryEnabled.value = data.memoryEnabled !== false;
  autoCaptureEnabled.value = Boolean(data.autoCaptureEnabled);
  maxMemories.value = typeof data.maxMemories === 'number' && data.maxMemories > 0 ? data.maxMemories : 100;
  items.value = Array.isArray(data.items) ? data.items : [];
  count.value = typeof data.count === 'number' ? data.count : items.value.length;
  loaded.value = true;
  requiresAuth.value = false;
  loadError.value = null;

  void nextTick(() => {
    syncSwitches();
    syncSelectValue(addCategoryRef.value, newCategory.value);
  });
}

async function loadProfile(opts: { silent?: boolean } = {}) {
  const seq = ++loadSeq;
  if (!opts.silent) {
    loading.value = true;
    loadError.value = null;
    requiresAuth.value = false;
  }
  try {
    const res = await fetch('/api/getDeveloperMemoryProfile()', {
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
        ? 'Joule Memory is currently unavailable.'
        : 'Could not load Joule Memory. Please try again.';
      if (!loaded.value) {
        loadError.value = msg;
      } else {
        feedback.value = { design: 'Negative', message: msg };
      }
      return;
    }
    const data = (await res.json()) as MemoryProfileResponse;
    if (seq !== loadSeq) return;
    applyProfile(data);
  } catch {
    if (seq !== loadSeq) return;
    const msg = 'Could not load Joule Memory. Please try again.';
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

async function persistSettings(nextEnabled: boolean, nextAuto: boolean) {
  const prevEnabled = memoryEnabled.value;
  const prevAuto = autoCaptureEnabled.value;

  memoryEnabled.value = nextEnabled;
  autoCaptureEnabled.value = nextAuto;
  savingSettings.value = true;
  feedback.value = null;

  try {
    const res = await csrfFetch('/api/setDeveloperMemorySettings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        memoryEnabled: nextEnabled,
        autoCaptureEnabled: nextAuto,
      }),
    });
    if (isUnauthenticatedResponse(res)) {
      memoryEnabled.value = prevEnabled;
      autoCaptureEnabled.value = prevAuto;
      markUnauthenticated();
      return;
    }
    if (!res.ok) {
      memoryEnabled.value = prevEnabled;
      autoCaptureEnabled.value = prevAuto;
      feedback.value = {
        design: 'Negative',
        message: res.status === 503
          ? 'Joule Memory is currently unavailable.'
          : 'Could not update memory settings. Please try again.',
      };
      return;
    }
    const data = await res.json();
    memoryEnabled.value = data.memoryEnabled !== false;
    autoCaptureEnabled.value = Boolean(data.autoCaptureEnabled);
    broadcastMemoryChanged();
    showToast('Memory settings updated.');
  } catch (err) {
    memoryEnabled.value = prevEnabled;
    autoCaptureEnabled.value = prevAuto;
    if (err instanceof CsrfFetchError && isUnauthenticatedResponse(err.response)) {
      markUnauthenticated();
      return;
    }
    feedback.value = {
      design: 'Negative',
      message: 'Could not update memory settings. Please try again.',
    };
  } finally {
    savingSettings.value = false;
    await nextTick();
    syncSwitches();
  }
}

function readNextSwitchState(ev: any, current: boolean): boolean {
  const raw = ev?.target?.checked;
  if (typeof raw === 'boolean' && raw !== current) return raw;
  return !current;
}

function onToggleMemoryEnabled(ev: any) {
  if (!featureEnabled.value || savingSettings.value) {
    syncSwitches();
    return;
  }
  const nextEnabled = readNextSwitchState(ev, memoryEnabled.value);
  void persistSettings(nextEnabled, autoCaptureEnabled.value);
}

function onToggleAutoCapture(ev: any) {
  if (autoCaptureDisabled.value) {
    syncSwitches();
    return;
  }
  const nextAuto = readNextSwitchState(ev, autoCaptureEnabled.value);
  void persistSettings(memoryEnabled.value, nextAuto);
}

function onAddCategoryChange(ev: any) {
  const raw = ev?.detail?.selectedOption?.value ?? ev?.target?.value;
  if (raw && MEMORY_CATEGORIES.some((c) => c.key === raw)) {
    newCategory.value = raw as MemoryCategoryKey;
  }
}

function onAddInput(ev: any) {
  newContent.value = String(ev?.target?.value ?? '');
}

async function onAddMemory() {
  if (!canWrite.value || adding.value) return;
  const trimmed = newContent.value.trim();
  if (!trimmed) return;

  adding.value = true;
  feedback.value = null;
  try {
    const res = await csrfFetch('/api/addDeveloperMemory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        category: newCategory.value,
        content: trimmed,
      }),
    });
    if (isUnauthenticatedResponse(res)) {
      markUnauthenticated();
      return;
    }
    let data: any = null;
    try { data = await res.json(); } catch { /* ignore */ }

    if (!res.ok) {
      const msg = data?.error?.message
        || (res.status === 503 ? 'Joule Memory is currently unavailable.' : 'Could not save memory. Please try again.');
      feedback.value = { design: 'Negative', message: msg };
      return;
    }
    if (data && (data.status === 'blocked' || data.status === 'limit_reached')) {
      feedback.value = {
        design: 'Negative',
        message: data.userMessage || 'Could not save memory.',
      };
      return;
    }
    if (data && data.status === 'skipped') {
      newContent.value = '';
      feedback.value = {
        design: 'Information',
        message: data.userMessage || 'Already saved in your memories.',
      };
      return;
    }

    newContent.value = '';
    broadcastMemoryChanged();
    await loadProfile({ silent: true });
    showToast('Memory saved.');
  } catch (err) {
    if (err instanceof CsrfFetchError && isUnauthenticatedResponse(err.response)) {
      markUnauthenticated();
      return;
    }
    feedback.value = {
      design: 'Negative',
      message: 'Could not save memory. Please try again.',
    };
  } finally {
    adding.value = false;
  }
}

function onFilterChange(ev: any) {
  const cat = ev?.detail?.selectedItems?.[0]?.dataset?.category
    ?? ev?.detail?.selectedItem?.dataset?.category
    ?? ev?.target?.dataset?.category;
  if (cat === 'all' || MEMORY_CATEGORIES.some((c) => c.key === cat)) {
    selectedCategory.value = cat;
  }
}

function setSelectedCategory(cat: 'all' | MemoryCategoryKey) {
  selectedCategory.value = cat;
}

function startEdit(item: MemoryItem) {
  if (!canWrite.value) return;
  feedback.value = null;
  editingId.value = item.ID;
  editCategory.value = item.category;
  editContent.value = item.content || '';
  void nextTick(() => {
    syncSelectValue(editCategoryRef.value, editCategory.value);
  });
}

function cancelEdit() {
  editingId.value = null;
  editContent.value = '';
  feedback.value = null;
}

function onEditCategoryChange(ev: any) {
  const raw = ev?.detail?.selectedOption?.value ?? ev?.target?.value;
  if (raw && MEMORY_CATEGORIES.some((c) => c.key === raw)) {
    editCategory.value = raw as MemoryCategoryKey;
  }
}

function onEditInput(ev: any) {
  editContent.value = String(ev?.target?.value ?? '');
}

async function onSaveEdit(item: MemoryItem) {
  if (!canWrite.value || savingEdit.value) return;
  const trimmed = editContent.value.trim();
  if (!trimmed) return;

  savingEdit.value = true;
  feedback.value = null;
  try {
    const res = await csrfFetch('/api/updateDeveloperMemory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        memoryId: item.ID,
        category: editCategory.value,
        content: trimmed,
      }),
    });
    if (isUnauthenticatedResponse(res)) {
      markUnauthenticated();
      return;
    }
    if (res.status === 404) {
      editingId.value = null;
      feedback.value = {
        design: 'Information',
        message: 'This memory was already deleted.',
      };
      await loadProfile({ silent: true });
      return;
    }
    let data: any = null;
    try { data = await res.json(); } catch { /* ignore */ }

    if (!res.ok) {
      const msg = data?.error?.message
        || (res.status === 503 ? 'Joule Memory is currently unavailable.' : 'Could not update memory. Please try again.');
      feedback.value = { design: 'Negative', message: msg };
      return;
    }
    if (data && (data.status === 'blocked' || data.status === 'limit_reached')) {
      feedback.value = {
        design: 'Negative',
        message: data.userMessage || 'Could not update memory.',
      };
      return;
    }
    if (data && data.status === 'skipped') {
      editingId.value = null;
      feedback.value = {
        design: 'Information',
        message: data.userMessage || 'Already saved in your memories.',
      };
      return;
    }

    editingId.value = null;
    broadcastMemoryChanged();
    await loadProfile({ silent: true });
    showToast('Memory updated.');
  } catch (err) {
    if (err instanceof CsrfFetchError && isUnauthenticatedResponse(err.response)) {
      markUnauthenticated();
      return;
    }
    feedback.value = {
      design: 'Negative',
      message: 'Could not update memory. Please try again.',
    };
  } finally {
    savingEdit.value = false;
  }
}

async function onDeleteMemory(item: MemoryItem) {
  if (!canWrite.value || deletingId.value) return;
  deletingId.value = item.ID;
  feedback.value = null;
  try {
    const res = await csrfFetch('/api/deleteDeveloperMemory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ memoryId: item.ID, hard: true }),
    });
    if (isUnauthenticatedResponse(res)) {
      markUnauthenticated();
      return;
    }
    if (res.status === 404) {
      if (editingId.value === item.ID) {
        editingId.value = null;
      }
      feedback.value = {
        design: 'Information',
        message: 'This memory was already deleted.',
      };
      await loadProfile({ silent: true });
      return;
    }
    if (!res.ok) {
      feedback.value = {
        design: 'Negative',
        message: res.status === 503
          ? 'Joule Memory is currently unavailable.'
          : 'Could not delete memory. Please try again.',
      };
      return;
    }
    if (editingId.value === item.ID) {
      editingId.value = null;
    }
    broadcastMemoryChanged();
    await loadProfile({ silent: true });
    showToast('Memory deleted.');
  } catch (err) {
    if (err instanceof CsrfFetchError && isUnauthenticatedResponse(err.response)) {
      markUnauthenticated();
      return;
    }
    feedback.value = {
      design: 'Negative',
      message: 'Could not delete memory. Please try again.',
    };
  } finally {
    deletingId.value = null;
  }
}

async function onExport(format: 'json' | 'markdown') {
  if (exporting.value) return;
  exporting.value = format;
  feedback.value = null;
  try {
    const res = await fetch(`/api/exportDeveloperMemories(format='${format}')`, {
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
        message: 'Could not export memories. Please try again.',
      };
      return;
    }
    const data = await res.json();
    const fallbackMime = format === 'markdown'
      ? 'text/markdown;charset=utf-8'
      : 'application/json;charset=utf-8';
    const blob = new Blob([data.content || ''], {
      type: data.mimeType || fallbackMime,
    });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = data.filename || (format === 'markdown' ? 'joule-memory.md' : 'joule-memory.json');
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      // Defer revocation so the browser's async download stream can read the Blob URL.
      setTimeout(() => URL.revokeObjectURL(url), 0);
    }
    showToast(format === 'markdown' ? 'Exported Markdown.' : 'Exported JSON.');
  } catch {
    feedback.value = {
      design: 'Negative',
      message: 'Could not export memories. Please try again.',
    };
  } finally {
    exporting.value = null;
  }
}

function openClearDialog() {
  if (count.value === 0 || clearingAll.value) return;
  clearDialogOpen.value = true;
  const dlg = getClearDialogEl();
  if (dlg) dlg.open = true;
}

function closeClearDialog() {
  clearDialogOpen.value = false;
  const dlg = getClearDialogEl();
  if (dlg) dlg.open = false;
}

function onClearDialogClose() {
  clearDialogOpen.value = false;
}

async function confirmClearAll() {
  if (clearingAll.value) return;
  clearingAll.value = true;
  feedback.value = null;
  try {
    const res = await csrfFetch('/api/clearAllDeveloperMemories', {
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
      closeClearDialog();
      feedback.value = {
        design: 'Negative',
        message: 'Could not clear memories. Please try again.',
      };
      return;
    }
    closeClearDialog();
    editingId.value = null;
    broadcastMemoryChanged();
    await loadProfile({ silent: true });
    showToast('All memories cleared.');
  } catch (err) {
    closeClearDialog();
    if (err instanceof CsrfFetchError && isUnauthenticatedResponse(err.response)) {
      markUnauthenticated();
      return;
    }
    feedback.value = {
      design: 'Negative',
      message: 'Could not clear memories. Please try again.',
    };
  } finally {
    clearingAll.value = false;
  }
}

watch(clearDialogOpen, (open) => {
  const dlg = getClearDialogEl();
  if (dlg) dlg.open = open;
});

watch(newCategory, (v) => syncSelectValue(addCategoryRef.value, v));
watch([editingId, editCategory], () => {
  if (editingId.value) {
    void nextTick(() => syncSelectValue(editCategoryRef.value, editCategory.value));
  }
});
watch([memoryEnabled, autoCaptureEnabled], () => {
  void nextTick(syncSwitches);
});

onMounted(async () => {
  const dlg = getClearDialogEl();
  if (dlg) dlg.open = false;

  try {
    if (typeof BroadcastChannel === 'function') {
      memoryChannel = new BroadcastChannel('joule-memory');
      memoryChannel.addEventListener('message', (ev: MessageEvent) => {
        if (ev?.data?.type === 'memory-changed') {
          void loadProfile({ silent: true });
        }
      });
    }
  } catch {
    memoryChannel = null;
  }

  await loadProfile();
});

onUnmounted(() => {
  if (memoryChannel) {
    try { memoryChannel.close(); } catch { /* ignore */ }
    memoryChannel = null;
  }
});

defineExpose({
  loading,
  loaded,
  requiresAuth,
  loadError,
  featureEnabled,
  implicitCaptureAvailable,
  memoryEnabled,
  autoCaptureEnabled,
  maxMemories,
  count,
  items,
  isNearCapacity,
  selectedCategory,
  visibleGroups,
  newCategory,
  newContent,
  editingId,
  editCategory,
  editContent,
  clearDialogOpen,
  feedback,
  toastMessage,
  loadProfile,
  onToggleMemoryEnabled,
  onToggleAutoCapture,
  onAddCategoryChange,
  onAddMemory,
  onFilterChange,
  setSelectedCategory,
  startEdit,
  cancelEdit,
  onEditCategoryChange,
  onSaveEdit,
  onDeleteMemory,
  onExport,
  openClearDialog,
  closeClearDialog,
  confirmClearAll,
  isSafeConceptSlug,
});
</script>

<style scoped>
.joule-mem {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.joule-mem__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
}

.joule-mem__subtitle {
  display: block;
  margin-top: 0.25rem;
  color: var(--sapContent_LabelColor, #556b82);
}

.joule-mem__capacity {
  display: inline-flex;
  align-items: center;
  padding: 0.2rem 0.6rem;
  border-radius: 999px;
  font-size: 0.85rem;
  font-weight: 600;
  white-space: nowrap;
  background: var(--sapInformationBackground, #e5f2ff);
  color: var(--sapInformativeTextColor, #0070f2);
  border: 1px solid var(--sapInformationBorderColor, #1b90ff);
}

.joule-mem__capacity--warn {
  background: var(--sapWarningBackground, #fff8d6);
  color: var(--sapCriticalTextColor, #a93e00);
  border-color: var(--sapWarningBorderColor, #e76500);
}

.joule-mem__load-error {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.5rem;
}

.joule-mem__settings {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding: 0.75rem 1rem;
  border: 1px solid var(--sapList_BorderColor, #d9e0e7);
  border-radius: 0.5rem;
  background: var(--sapList_Background, #ffffff);
}

.joule-mem__switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}

.joule-mem__switch-text {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  min-width: 0;
}

.joule-mem__hint {
  font-size: 0.82rem;
  color: var(--sapContent_LabelColor, #556b82);
}

.joule-mem__feedback-region:empty {
  display: none;
}

.joule-mem__add-form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.joule-mem__select {
  min-width: 12rem;
}

.joule-mem__input {
  flex: 1 1 16rem;
  min-width: 12rem;
}

.joule-mem__filter-bar {
  overflow-x: auto;
}

.joule-mem__empty {
  padding: 1rem;
  border: 1px dashed var(--sapList_BorderColor, #d9e0e7);
  border-radius: 0.5rem;
  color: var(--sapContent_LabelColor, #556b82);
}

.joule-mem__groups {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.joule-mem__group-title {
  margin-bottom: 0.4rem;
}

.joule-mem__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.joule-mem__item {
  padding: 0.65rem 0.85rem;
  border: 1px solid var(--sapList_BorderColor, #d9e0e7);
  border-radius: 0.5rem;
  background: var(--sapList_Background, #ffffff);
}

.joule-mem__content {
  margin: 0 0 0.45rem;
  color: var(--sapTextColor, #1d2d3e);
  word-break: break-word;
}

.joule-mem__item-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
}

.joule-mem__meta {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  font-size: 0.8rem;
  color: var(--sapContent_LabelColor, #556b82);
}

.joule-mem__source {
  display: inline-block;
  padding: 0.08rem 0.45rem;
  border-radius: 0.25rem;
  font-weight: 600;
  font-size: 0.75rem;
  background: var(--sapNeutralBackground, #eff1f2);
  color: var(--sapNeutralTextColor, #475e75);
}

.joule-mem__source--chat_explicit {
  background: var(--sapInformationBackground, #e5f2ff);
  color: var(--sapInformativeTextColor, #0070f2);
}

.joule-mem__source--chat_implicit {
  background: var(--sapPositiveBackground, #f0faf4);
  color: var(--sapPositiveTextColor, #256f3a);
}

.joule-mem__source--mcp {
  background: var(--sapWarningBackground, #fff8d6);
  color: var(--sapCriticalTextColor, #a93e00);
}

.joule-mem__concept {
  color: var(--sapLinkColor, #0064d9);
  text-decoration: none;
}

.joule-mem__concept:hover {
  text-decoration: underline;
}

.joule-mem__row-actions {
  display: flex;
  align-items: center;
  gap: 0.25rem;
}

.joule-mem__edit-form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.joule-mem__edit-actions {
  display: flex;
  align-items: center;
  gap: 0.25rem;
}

.joule-mem__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
  padding-top: 0.5rem;
  border-top: 1px solid var(--sapList_BorderColor, #d9e0e7);
}

.joule-mem__export-group {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.joule-mem__dialog-body {
  max-width: 28rem;
  padding: 0.5rem 0;
}

.joule-mem__dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  width: 100%;
  padding: 0.5rem 0;
}
</style>
