// test/unit/shared-bundle-exports-parity.test.js
//
// Guards the CF deploy barrel gap where local dev / unit tests resolve
// workspace source (`packages/content/*`, `packages/core/*`) directly, while
// CF runtime falls back to `srv/lib/_shared/{content,core}.bundle.mjs` built
// from `packages/{content,core}/index.js`. Any symbol re-exported by a
// `srv/lib/*.js` shim MUST also be exported by the corresponding CF bundle.

import { describe, it, expect } from 'vitest';
import * as contentShim from '../../srv/lib/content-store.js';
import * as stagedShim from '../../srv/lib/staged-rules-vr-answers.js';
import * as contentBundle from '../../srv/lib/_shared/content.bundle.mjs';
import * as coreBundle from '../../srv/lib/_shared/core.bundle.mjs';

describe('CF _shared/*.bundle.mjs barrel export parity', () => {
  it('content.bundle.mjs exports every handler/middleware re-exported by srv/lib/content-store.js', () => {
    const inlineOnly = new Set(['snippetDepsHandler']);
    for (const [name, val] of Object.entries(contentShim)) {
      if (inlineOnly.has(name)) continue;
      expect(val, `srv/lib/content-store.js export '${name}' must be defined`).toBeDefined();
      expect(
        contentBundle[name],
        `packages/content/index.js (content.bundle.mjs) is missing export '${name}'`,
      ).toBeDefined();
    }
    expect(typeof contentBundle.contentStagingOrPublishAuthMiddleware).toBe('function');
  });

  it('core.bundle.mjs exports every helper re-exported by srv/lib/staged-rules-vr-answers.js and job-lock', () => {
    for (const [name, val] of Object.entries(stagedShim)) {
      expect(val, `srv/lib/staged-rules-vr-answers.js export '${name}' must be defined`).toBeDefined();
      expect(
        coreBundle[name],
        `packages/core/index.js (core.bundle.mjs) is missing export '${name}'`,
      ).toBeDefined();
    }
    expect(typeof coreBundle.assertStagingSlugRepoAllowed).toBe('function');
    expect(typeof coreBundle.verifyOrRenewLock).toBe('function');
  });
});
