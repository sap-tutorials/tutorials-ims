'use strict'
// github-app-token.cjs is copied from packages/core by bundle-shared.cjs.
// Require only local files: backend/workspace paths do not exist on CF.
const { createGithubTokenResolver } = require('./github-app-token.cjs')
const { resolveSecret, withResolvedSecret } = require('./credstore-secret')
module.exports = createGithubTokenResolver({ resolveSecret, withResolvedSecret })
