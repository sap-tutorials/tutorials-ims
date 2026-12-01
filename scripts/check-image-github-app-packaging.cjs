#!/usr/bin/env node
// Fail before packaging if a runtime would load stale/missing image auth code.
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(root, 'packages/core/github-app-token.cjs'))
for (const dir of ['srv/lib/_shared', 'srv-qa/lib/_shared', 'approuter/lib']) {
  const file = path.join(root, dir, 'github-app-token.cjs')
  if (!fs.existsSync(file) || !source.equals(fs.readFileSync(file))) {
    throw new Error(`Missing or stale ${path.relative(root, file)}; run npm run prebuild:shared-bundle`)
  }
  const engine = require(file)
  if (typeof engine.createGithubTokenResolver !== 'function') throw new Error(`Invalid resolver in ${file}`)
}
for (const dir of ['srv/lib/_shared', 'srv-qa/lib/_shared']) {
  for (const dependency of ['img-cdn-fetch.cjs', 'img-cdn-retry.cjs', 'image-ingest.cjs', 'attachment-ingest.cjs']) {
    const sourceFile = path.join(root, 'packages/content', dependency)
    const bundledFile = path.join(root, dir, dependency)
    if (!fs.existsSync(bundledFile) || !fs.readFileSync(sourceFile).equals(fs.readFileSync(bundledFile))) {
      throw new Error(`Missing or stale ${path.relative(root, bundledFile)}; run npm run prebuild:shared-bundle`)
    }
    require(bundledFile)
  }
}
// Standalone CJS resolver must load without any workspace package imports.
if (typeof require(path.join(root, 'approuter/lib/github-image-token.js')).resolveImageGithubToken !== 'function') {
  throw new Error('Approuter image token resolver unavailable')
}
console.log('GitHub image App engine matches source and loads in main, QA, and approuter')
