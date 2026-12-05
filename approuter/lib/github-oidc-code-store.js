'use strict'

const crypto = require('node:crypto')
let clientPromise

function objectValue(value) {
  return typeof value === 'string' ? JSON.parse(value) : value
}

function connectionOptions(credentials) {
  const tls = objectValue(credentials.tls)
  const uri = credentials.uri || credentials.url
  const url = uri ? new URL(uri) : null
  if (url && !['redis:', 'rediss:'].includes(url.protocol)) throw new Error('Unsupported Redis protocol')
  const host = credentials.hostname || credentials.host || url?.hostname || tls?.hostname || tls?.host
  const port = Number(credentials.port || url?.port || tls?.port || 6379)
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid Redis binding')
  const options = {
    host, port, username: credentials.username || (url?.username ? decodeURIComponent(url.username) : undefined),
    password: credentials.password || (url?.password ? decodeURIComponent(url.password) : undefined),
    lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 1,
    connectTimeout: 5000, commandTimeout: 3000, retryStrategy: () => null, protocol: 2,
  }
  if (tls || credentials.ca_base64 || url?.protocol === 'rediss:') {
    options.tls = { servername: host, rejectUnauthorized: true }
    const ca = credentials.ca_base64
      ? Buffer.from(credentials.ca_base64, 'base64').toString('utf8')
      : tls?.ca || tls?.server_ca || tls?.sslrootcert
    if (ca) options.tls.ca = ca
    if (tls?.sslcert) options.tls.cert = tls.sslcert
    if (tls?.sslkey) options.tls.key = tls.sslkey
  }
  const sentinels = objectValue(credentials.sentinel_nodes)
  if (sentinels?.length) {
    options.sentinels = sentinels.map(node => ({ host: node.hostname || node.host, port: Number(node.port) }))
    options.name = url?.hash?.slice(1) || 'mymaster'
    options.sentinelPassword = options.password
  }
  return { options, cluster: Boolean(objectValue(credentials.cluster_mode)) }
}

async function redisClient() {
  if (clientPromise) {
    const existing = await clientPromise
    if (existing.status === 'ready') return existing
    existing.disconnect()
    clientPromise = null
  }
  if (!clientPromise) {
    clientPromise = (async () => {
      const services = JSON.parse(process.env.VCAP_SERVICES || '{}')
      const name = process.env.GITHUB_OIDC_REDIS_INSTANCE || 'tutorials-redis-websocket'
      const binding = Object.values(services).flat().find(service => service.name === name)
      if (!binding?.credentials) throw new Error('OIDC code store binding missing')
      const Redis = require('ioredis')
      const { options, cluster } = connectionOptions(binding.credentials)
      const client = cluster
        ? new Redis.Cluster([{ host: options.host, port: options.port }], { lazyConnect: true, redisOptions: options })
        : new Redis(options)
      client.on('error', () => console.warn('[github-oidc] code store connection unavailable'))
      try { await client.connect() } catch { client.disconnect(); throw new Error('OIDC code store unavailable') }
      return client
    })().catch(error => { clientPromise = null; throw error })
  }
  return clientPromise
}

const CONSUME = "if redis.call('GET', KEYS[1]) then redis.call('DEL', KEYS[1]); return 1 else return 0 end"
const RATE = "local n = redis.call('INCR', KEYS[1]); if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end; return n"
function codeKey(code, issuer, namespace) {
  const hash = value => crypto.createHash('sha256').update(value).digest('hex')
  return `${namespace}:issued:${hash(issuer)}:${hash(code)}`
}

// Issued markers fail closed on eviction/restart. Store only code hashes,
// partitioned by issuer, and consume atomically across AppRouter instances.
function createCodeStore(getClient = redisClient, namespace = 'github-oidc') {
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(namespace)) throw new Error('Invalid code-store namespace')
  return {
    async issue(code, issuer, ttlSeconds) {
      const client = await getClient()
      return await client.set(codeKey(code, issuer, namespace), '1', 'EX', ttlSeconds, 'NX') === 'OK'
    },
    async consume(code, issuer) {
      const client = await getClient()
      return Number(await client.eval(CONSUME, 1, codeKey(code, issuer, namespace))) === 1
    },
    async allow(bucket, issuer, windowSeconds, limit) {
      if (!Number.isInteger(windowSeconds) || windowSeconds < 1 || !Number.isInteger(limit) || limit < 1) throw new Error('Invalid rate policy')
      const client = await getClient()
      const key = codeKey(bucket, issuer, namespace).replace(':issued:', ':rate:')
      return Number(await client.eval(RATE, 1, key, windowSeconds)) <= limit
    },
  }
}

module.exports = { codeStore: createCodeStore(), createCodeStore, connectionOptions }
