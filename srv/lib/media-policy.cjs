'use strict'
try { module.exports = require('@tutorials/content/media-policy.cjs') }
catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error
  module.exports = require('./_shared/media-policy.cjs')
}
