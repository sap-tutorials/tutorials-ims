'use strict'

const crypto = require('node:crypto')
let trustedClientIp
try { ({ trustedClientIp } = require('../../packages/core/trusted-client-ip.cjs')) }
catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error
  ;({ trustedClientIp } = require('./trusted-client-ip.cjs'))
}
const hash = value => crypto.createHash('sha256').update(value).digest('hex')
const unverifiedCharged = Symbol('oauth-unverified-charged')

// The issuer is fixed, not the inbound Host. Invalid actors are sharded to cap
// Redis cardinality; verified identities are bounded by the global admission cap
// and the 60-second TTL. Never use asserted client IDs or forwarded IPs here.
async function allowOAuth(store, req, endpoint, tier, identity, env = process.env) {
  if (!/^\/(?:mcp-oauth\/(?:authorize|consent|callback|token|register)|sap-oauth\/(?:authorize|consent|complete|token))$/.test(endpoint)) {
    throw new Error('Invalid OAuth rate endpoint')
  }
  if (!['backstop', 'verified', 'unverified'].includes(tier) ||
      (tier === 'verified' && (typeof identity !== 'string' || !identity))) throw new Error('Invalid OAuth rate identity')
  const issuer = 'oauth-rate-v1'
  if (tier === 'backstop') return store.allow(endpoint + ':backstop', issuer, 60, 12000)
  if (tier === 'verified') {
    return store.allow(endpoint + ':verified:' + hash(identity), issuer, 60, 240)
  }
  if (req[unverifiedCharged]) return true
  let trustedProxyChain
  try { trustedProxyChain = JSON.parse(env.TRUSTED_PROXY_CHAIN || 'null') } catch {}
  const peer = trustedClientIp(req, { trustedProxyChain })
  const shard = parseInt(hash(peer).slice(0, 8), 16) % 1024
  if (!await store.allow(endpoint + ':unverified:global', issuer, 60, 1200)) return false
  const allowed = await store.allow(endpoint + ':unverified:' + shard, issuer, 60, 60)
  if (allowed) req[unverifiedCharged] = true
  return allowed
}

module.exports = { allowOAuth }
