// 1-click "Open in Joule" handoff (#3477 Step 4).
// Uses window.joule.openWithPrefill(text) when embedded /js/joule.js is loaded,
// falling back to a bounded /?joule=open&joule_prompt=... URL + clipboard copy.

declare global {
  interface Window {
    joule?: {
      openWithPrefill?: (arg: string | { text: string; focus?: 'input' | 'send' }) => void;
    };
  }
}

const MAX_URL_PROMPT_CHARS = 1800;

export interface JouleHandoffResult {
  method: 'in-page' | 'url-fallback' | 'clipboard-fallback';
  message: string;
}

export async function openPromptInJoule(interpolatedPrompt: string): Promise<JouleHandoffResult> {
  const text = String(interpolatedPrompt || '').trim();
  if (!text) {
    return { method: 'clipboard-fallback', message: 'Nothing to send to Joule.' };
  }

  // Preferred: in-place Joule drawer prefill without auto-sending
  if (typeof window !== 'undefined' && typeof window.joule?.openWithPrefill === 'function') {
    window.joule.openWithPrefill({ text, focus: 'input' });
    return { method: 'in-page', message: 'Opened in the embedded Joule assistant.' };
  }

  // Always copy full prompt to clipboard as safety net when falling back
  let copied = false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {
    copied = false;
  }

  if (text.length <= MAX_URL_PROMPT_CHARS && typeof window !== 'undefined') {
    const url = `/?joule=open&joule_prompt=${encodeURIComponent(text)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
    return {
      method: 'url-fallback',
      message: 'Opened Joule in a new tab with your prompt pre-filled.',
    };
  }

  if (typeof window !== 'undefined') {
    window.open('/?joule=open', '_blank', 'noopener,noreferrer');
  }
  return {
    method: 'clipboard-fallback',
    message: copied
      ? 'Prompt exceeds URL length — copied full prompt to clipboard and opened Joule.'
      : 'Opened Joule in a new tab. Copy your prompt from the toolbar to paste it in.',
  };
}
