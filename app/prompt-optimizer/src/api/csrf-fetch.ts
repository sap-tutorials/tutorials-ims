/**
 * Re-export canonical AppRouter CSRF fetch wrapper.
 * Mirrors app/ontology-studio/src/api/csrf-fetch.ts so authenticated
 * mutating calls (POST /prompt-optimizer-api/optimize) transparently
 * complete the AppRouter x-csrf-token handshake.
 */
export {
  csrfFetch,
  CsrfFetchError,
  _resetCsrfTokenCacheForTests,
  _seedCsrfTokenForTests,
  _getCsrfTokenForTests,
} from '../../../../hugo/assets/js/csrf-fetch';
