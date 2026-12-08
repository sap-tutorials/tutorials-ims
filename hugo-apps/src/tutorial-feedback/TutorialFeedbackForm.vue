<template>
  <div v-if="state === 'idle' || state === 'submitting' || state === 'error'">
    <h3 class="popup-title">How was this tutorial?</h3>
    <form @submit.prevent="onSubmit">
      <div v-for="row in rows" :key="row.key" class="feedback-row">
        <label>{{ row.label }}</label>
        <div class="feedback-scale">
          <button v-for="n in 11" :key="n" type="button"
                  :class="{ selected: form[row.key] === n - 1 }"
                  @click="form[row.key] = n - 1">{{ n - 1 }}</button>
          <button type="button" :class="{ selected: form[row.key] === null }"
                  @click="form[row.key] = null">N/A</button>
        </div>
      </div>
      <label class="feedback-row">
        <span>Additional comments (private to author — your identity stays hidden)</span>
        <textarea
          v-model="form.comment"
          maxlength="2000"
          rows="3"
          placeholder="What worked well or could be clearer? For public Q&A or broken steps, use SAP Community or GitHub."
        ></textarea>
      </label>
      <label
        v-if="form.wasAuthenticated"
        class="feedback-reply-optin"
        data-testid="allow-author-reply"
      >
        <input v-model="form.allowAuthorReply" type="checkbox" />
        <span>Allow the tutorial author to send me a blind reply via email (your name and email stay hidden from the author)</span>
      </label>
      <p v-else class="feedback-signin-hint" data-testid="signin-reply-hint">
        Sign in if you would like the option to receive a blind email reply from the author.
      </p>
      <div
        v-if="showQuestionNudge"
        class="feedback-nudge"
        data-testid="question-nudge"
        role="status"
        aria-live="polite"
      >
        <p class="feedback-nudge__text">
          <strong>Asking a troubleshooting question or reporting a bug?</strong> For public 2-way Q&amp;A or issue tracking, carry your comment into a GitHub issue or SAP Community:
        </p>
        <div class="feedback-nudge__links">
          <a :href="githubIssueHref" target="_blank" rel="noopener noreferrer">Report issue on GitHub (pre-filled) &#x2197;</a>
          <a :href="communitySearchHref" target="_blank" rel="noopener noreferrer">Search / Ask in SAP Community &#x2197;</a>
        </div>
      </div>
      <input v-model="form.honeypot" type="text" name="honeypot"
             tabindex="-1" autocomplete="off" aria-hidden="true"
             style="position:absolute;left:-9999px" />
      <div v-if="state === 'error'" class="feedback-error">{{ error }}</div>
      <button type="submit" :disabled="state === 'submitting'" class="feedback-btn">
        {{ state === 'submitting' ? 'Submitting…' : 'Submit' }}
      </button>
    </form>
  </div>
  <div v-else-if="state === 'success'" class="feedback-success">
    <h3 class="popup-title">Thanks for your feedback!</h3>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, reactive, onMounted } from 'vue';
import { probeAuth, submitFeedback } from './api';
import type { FeedbackSubmission } from './types';
import {
  buildCommunitySearchUrl,
  buildGithubIssueUrl,
  looksLikeQuestion,
  readPageFeedbackContext,
} from '../shared/feedback-links';

const props = defineProps<{ slug: string; onClose: () => void }>();

const rows = [
  { key: 'ratingUseCase',     label: 'Helpful for my use case' },
  { key: 'ratingRelevance',   label: 'Relevant to my work' },
  { key: 'ratingDuration',    label: 'Right length' },
  { key: 'ratingStructure',   label: 'Well structured' },
  { key: 'ratingInteresting', label: 'Interesting' },
  { key: 'ratingVisuals',     label: 'Good visuals & code samples' },
  { key: 'npsScore',          label: 'Likely to recommend to a colleague' }
] as const;

const state = ref<'idle' | 'submitting' | 'success' | 'error'>('idle');
const error = ref('');
const form = reactive<FeedbackSubmission>({
  tutorialSlug: props.slug,
  ratingUseCase: null, ratingRelevance: null, ratingDuration: null,
  ratingStructure: null, ratingInteresting: null, ratingVisuals: null,
  npsScore: null, comment: '', wasAuthenticated: false, allowAuthorReply: true, honeypot: ''
});

const showQuestionNudge = computed(() => looksLikeQuestion(form.comment));
const githubIssueHref = computed(() => {
  const ctx = readPageFeedbackContext(props.slug);
  return buildGithubIssueUrl({ ...ctx, comment: form.comment });
});
const communitySearchHref = computed(() => {
  const ctx = readPageFeedbackContext(props.slug);
  return buildCommunitySearchUrl(ctx);
});

onMounted(async () => { form.wasAuthenticated = await probeAuth(); });

async function onSubmit() {
  state.value = 'submitting';
  try {
    await submitFeedback(form);
    state.value = 'success';
    setTimeout(() => props.onClose(), 2000);
  } catch (e: any) {
    error.value = e.message || 'Submission failed';
    state.value = 'error';
  }
}
</script>

<style scoped>
.feedback-row { display: flex; flex-direction: column; gap: 0.5rem; margin-bottom: 1rem; }
.feedback-scale { display: flex; gap: 0.25rem; flex-wrap: wrap; }
.feedback-scale button { min-width: 2rem; padding: 0.25rem; border: 1px solid var(--sapButton_BorderColor, #ccc); background: var(--sapButton_Background, #fff); cursor: pointer; }
.feedback-scale button.selected { background: var(--sapButton_Selected_Background, #0070f2); color: var(--sapButton_Selected_TextColor, #fff); }
.feedback-reply-optin { display: flex; align-items: flex-start; gap: 0.5rem; margin: 0 0 0.75rem; font-size: 0.8125rem; cursor: pointer; }
.feedback-reply-optin input { margin-top: 0.15rem; }
.feedback-signin-hint { margin: 0 0 0.75rem; font-size: 0.78rem; color: var(--sapContent_LabelColor, #6a6d70); }
.feedback-nudge { margin: 0 0 0.875rem; padding: 0.625rem 0.75rem; background: var(--sapInformationBackground, #e8f3ff); border: 1px solid var(--sapInformationBorderColor, #0070f2); border-radius: 0.375rem; font-size: 0.8125rem; }
.feedback-nudge__text { margin: 0 0 0.375rem; line-height: 1.4; }
.feedback-nudge__links { display: flex; flex-wrap: wrap; gap: 0.75rem; }
.feedback-nudge__links a { font-weight: 600; color: var(--sapLinkColor, #0070f2); text-decoration: underline; }
.feedback-error { color: #b00; margin: 0.5rem 0; }
</style>
