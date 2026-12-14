'use strict';
// Passthrough stub: re-exports from packages/content/attachment-store.cjs.
// In CF deployment (gen/srv-sage), scripts/bundle-shared.cjs copies
// attachment-store.cjs into srv-sage/lib/_shared/attachment-store.cjs.
try {
  module.exports = require('@tutorials/content/attachment-store.cjs');
} catch (e) {
  const isOuterMissing =
    e && e.code === 'MODULE_NOT_FOUND' &&
    String(e.message || '').includes('@tutorials/content/attachment-store.cjs');
  if (!isOuterMissing) throw e;
  module.exports = require('./_shared/attachment-store.cjs');
}
