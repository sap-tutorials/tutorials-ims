import type { FeedbackSubmission } from './types';
import { csrfFetch } from '../shared/csrf-fetch';

export async function probeAuth(): Promise<boolean> {
  try {
    const r = await fetch('/auth/user', { credentials: 'include' });
    return r.ok;
  } catch {
    return false;
  }
}

export async function submitFeedback(
  payload: FeedbackSubmission
): Promise<{ submissionId: string }> {
  const optIn = Boolean(
    payload.wasAuthenticated &&
    payload.allowAuthorReply &&
    payload.comment &&
    payload.comment.trim().length > 0
  );
  const r = await fetch('/feedback/submit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...payload, allowAuthorReply: optIn }),
  });
  if (!r.ok) {
    const body = await r.json().catch(() => ({}));
    throw new Error(body.error || `HTTP ${r.status}`);
  }
  const result = await r.json();
  if (optIn && result?.submissionId) {
    try {
      await csrfFetch('/api/optInFeedbackReply', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ submissionId: result.submissionId }),
      });
    } catch {
      /* non-fatal: feedback is still saved */
    }
  }
  return result;
}
