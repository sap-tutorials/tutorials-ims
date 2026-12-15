/**
 * Re-export canonical AppRouter CSRF fetch wrapper.
 * Mirrors app/analytics-explorer/src/api/csrf-fetch.ts so authenticated
 * mutating calls (e.g. POST /graph/saveOntologyRevision) transparently
 * complete the AppRouter x-csrf-token handshake.
 */
export {
  csrfFetch,
  CsrfFetchError,
  _resetCsrfTokenCacheForTests,
  _seedCsrfTokenForTests,
  _getCsrfTokenForTests,
} from '../../../../hugo/assets/js/csrf-fetch';
