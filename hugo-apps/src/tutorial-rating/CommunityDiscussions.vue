<template>
  <div v-if="loaded && hasAnyContent" class="cd" data-testid="community-discussions">
    <div
      v-if="effectiveCanonicalUrl"
      class="cd__canonical"
      data-testid="canonical-community-thread"
    >
      <div class="cd__canonical-info">
        <span class="cd__badge">Official Thread</span>
        <span class="cd__canonical-text">
          Join the dedicated SAP Community discussion thread for this {{ kind === 'mission' ? 'mission' : 'tutorial' }}.
        </span>
      </div>
      <a
        :href="effectiveCanonicalUrl"
        target="_blank"
        rel="noopener noreferrer"
        class="cd__canonical-link"
      >Open discussion thread &#x2197;</a>
    </div>

    <div
      v-if="kind === 'mission' && tutorialCanonicalThreads.length > 0"
      class="cd__tut-canonicals"
      data-testid="mission-tutorial-canonical-threads"
    >
      <h4 class="cd__subheading">Dedicated Tutorial Discussion Threads in this Mission</h4>
      <ul class="cd__tut-list">
        <li v-for="tc in tutorialCanonicalThreads" :key="tc.tutorialSlug" class="cd__tut-item">
          <a :href="tc.url" target="_blank" rel="noopener noreferrer" class="cd__thread-link">
            {{ tc.tutorialTitle }} &#x2197;
          </a>
          <a :href="`/tutorials/${tc.tutorialSlug}`" class="cd__tut-chip">View tutorial</a>
        </li>
      </ul>
    </div>

    <div v-if="threads.length > 0" class="cd__threads" data-testid="community-threads-list">
      <div class="cd__header">
        <h4 class="cd__subheading">
          {{ kind === 'mission' ? 'Active SAP Community Discussions across this Mission' : 'Recent SAP Community Discussions' }}
        </h4>
        <a
          v-if="searchUrl"
          :href="searchUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="cd__view-all"
        >View all in SAP Community &#x2197;</a>
      </div>
      <ul class="cd__list">
        <li v-for="t in threads" :key="t.id" class="cd__item" data-testid="community-thread-item">
          <div class="cd__item-main">
            <a :href="t.url" target="_blank" rel="noopener noreferrer" class="cd__thread-link">
              {{ t.subject }} &#x2197;
            </a>
            <a
              v-if="kind === 'mission' && t.tutorialSlug"
              :href="`/tutorials/${t.tutorialSlug}`"
              class="cd__tut-chip"
            >{{ t.tutorialTitle || t.tutorialSlug }}</a>
          </div>
          <div class="cd__item-meta">
            <span>by {{ t.authorLogin }}</span>
            <span class="cd__sep">&middot;</span>
            <span>{{ t.replyCount }} {{ t.replyCount === 1 ? 'reply' : 'replies' }}</span>
            <template v-if="t.postedAt">
              <span class="cd__sep">&middot;</span>
              <span>{{ formatDate(t.postedAt) }}</span>
            </template>
          </div>
        </li>
      </ul>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

export interface CommunityThread {
  id: string
  subject: string
  url: string
  postedAt?: string | null
  authorLogin: string
  replyCount: number
  tutorialSlug?: string
  tutorialTitle?: string
}

export interface TutorialCanonicalThread {
  tutorialSlug: string
  tutorialTitle: string
  url: string
}

const props = defineProps<{
  slug: string
  kind?: 'tutorial' | 'mission'
  title?: string
  initialCanonicalUrl?: string
}>()

const kind = computed(() => props.kind || 'tutorial')
const loaded = ref(false)
const canonicalThreadUrl = ref<string | null>(props.initialCanonicalUrl || null)
const tutorialCanonicalThreads = ref<TutorialCanonicalThread[]>([])
const threads = ref<CommunityThread[]>([])
const searchUrl = ref<string>('')

const effectiveCanonicalUrl = computed(() => canonicalThreadUrl.value || props.initialCanonicalUrl || null)
const hasAnyContent = computed(
  () =>
    Boolean(effectiveCanonicalUrl.value) ||
    tutorialCanonicalThreads.value.length > 0 ||
    threads.value.length > 0,
)

function publishCanonicalUrlToWindow(url: string | null) {
  if (url && typeof window !== 'undefined') {
    ;(window as unknown as { __tutorialCanonicalCommunityUrl?: string }).__tutorialCanonicalCommunityUrl = url
  }
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    })
  } catch {
    return iso.slice(0, 10)
  }
}

onMounted(async () => {
  if (props.initialCanonicalUrl) {
    publishCanonicalUrlToWindow(props.initialCanonicalUrl)
  }
  const pageTitle =
    props.title ||
    (typeof document !== 'undefined' ? document.documentElement?.dataset?.pageTitle || '' : '')
  const params = new URLSearchParams({
    kind: kind.value,
    slug: props.slug,
    ...(pageTitle ? { title: pageTitle } : {}),
  })
  try {
    const r = await fetch(`/feedback/community-threads?${params.toString()}`, {
      headers: { Accept: 'application/json' },
    })
    if (r.ok) {
      const body = await r.json()
      if (body?.canonicalThreadUrl) {
        canonicalThreadUrl.value = body.canonicalThreadUrl
        publishCanonicalUrlToWindow(body.canonicalThreadUrl)
      }
      if (Array.isArray(body?.tutorialCanonicalThreads)) {
        tutorialCanonicalThreads.value = body.tutorialCanonicalThreads
      }
      if (Array.isArray(body?.threads)) {
        threads.value = body.threads
      }
      if (typeof body?.searchUrl === 'string') {
        searchUrl.value = body.searchUrl
      }
    }
  } catch {
    /* fail-open */
  } finally {
    loaded.value = true
  }
})
</script>

<style scoped>
.cd {
  margin-top: 1.25rem;
  padding: 1rem 1.25rem;
  background: var(--sapList_Background, var(--sapBackgroundColor, #fff));
  border: 1px solid var(--sapList_BorderColor, #d9d9d9);
  border-radius: 0.5rem;
}
.cd__canonical {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.75rem 1rem;
  background: var(--sapInformationBackground, #e8f3ff);
  border: 1px solid var(--sapInformationBorderColor, #0070f2);
  border-radius: 0.375rem;
}
.cd__canonical + .cd__tut-canonicals,
.cd__canonical + .cd__threads {
  margin-top: 1rem;
}
.cd__canonical-info {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.cd__badge {
  display: inline-block;
  padding: 0.125rem 0.5rem;
  font-size: 0.75rem;
  font-weight: 700;
  color: #fff;
  background: var(--sapBrandColor, #0070f2);
  border-radius: 999px;
}
.cd__canonical-text {
  font-size: 0.875rem;
  color: var(--sapTextColor);
}
.cd__canonical-link {
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--sapLinkColor, #0070f2);
  text-decoration: underline;
}
.cd__header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
  margin-bottom: 0.5rem;
}
.cd__subheading {
  margin: 0 0 0.5rem;
  font-size: 0.9375rem;
  font-weight: 600;
  color: var(--sapTextColor);
}
.cd__header .cd__subheading {
  margin-bottom: 0;
}
.cd__view-all {
  font-size: 0.8125rem;
  color: var(--sapLinkColor, #0070f2);
  text-decoration: none;
}
.cd__view-all:hover {
  text-decoration: underline;
}
.cd__list,
.cd__tut-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.cd__item,
.cd__tut-item {
  padding: 0.5rem 0;
  border-top: 1px solid var(--sapList_BorderColor, #eee);
}
.cd__item:first-child,
.cd__tut-item:first-child {
  border-top: none;
}
.cd__item-main,
.cd__tut-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.cd__thread-link {
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--sapLinkColor, #0070f2);
  text-decoration: none;
}
.cd__thread-link:hover {
  text-decoration: underline;
}
.cd__tut-chip {
  font-size: 0.75rem;
  padding: 0.1rem 0.45rem;
  border-radius: 4px;
  background: var(--sapNeutralBackground, #f0f2f5);
  color: var(--sapContent_LabelColor, #555);
  text-decoration: none;
}
.cd__tut-chip:hover {
  text-decoration: underline;
}
.cd__item-meta {
  margin-top: 0.2rem;
  font-size: 0.75rem;
  color: var(--sapContent_LabelColor, #6a6d70);
}
.cd__sep {
  margin: 0 0.35rem;
}
</style>
