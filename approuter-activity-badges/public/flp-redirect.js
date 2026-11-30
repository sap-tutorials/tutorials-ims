'use strict';

// Legacy FLP bookmarks use fragments, which HTTP requests do not carry.
const legacyTool = window.location.hash.slice(1).split('?')[0];
const toolPath = legacyTool === 'selfie-ui' ? '/selfie/' : legacyTool === 'tags-ui' ? '/khoros/tags' : '/profile/';
window.location.replace(toolPath + window.location.search);
