'use strict';

const { isIP, BlockList } = require('node:net');

function normalizeIp(value) {
  if (typeof value !== 'string' || value.length > 64) return null;
  const ip = value.trim();
  const family = isIP(ip);
  if (!family || ip.includes('%')) return null;
  if (family === 4) return ip;
  const canonical = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  // Keep IPv4 and IPv4-mapped IPv6 socket addresses in the same bucket.
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(canonical);
  if (mapped) {
    const n = parseInt(mapped[1], 16) * 65536 + parseInt(mapped[2], 16);
    return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
  }
  return canonical;
}

function matches(ip, ranges) {
  if (!Array.isArray(ranges) || !ranges.length || ranges.length > 64) return false;
  const list = new BlockList();
  try {
    for (const range of ranges) {
      if (typeof range !== 'string') return false;
      const parts = range.split('/');
      const address = normalizeIp(parts[0]);
      if (!address || parts.length > 2) return false;
      const type = isIP(address) === 4 ? 'ipv4' : 'ipv6';
      if (parts.length === 1) list.addAddress(address, type);
      else {
        if (!/^\d+$/.test(parts[1])) return false;
        const prefix = Number(parts[1]);
        // A wildcard is not a meaningful proof of a proxy hop.
        if (prefix < 1 || prefix > (type === 'ipv4' ? 32 : 128)) return false;
        list.addSubnet(address, prefix, type);
      }
    }
    return list.check(ip, isIP(ip) === 4 ? 'ipv4' : 'ipv6');
  } catch { return false; }
}

/**
 * Synchronous, pure client attribution. trustedProxyChain is an ordered array
 * of IP/CIDR allowlists: socket peer first, then XFF proxy hops right-to-left.
 * Each hop must be verified from deployment topology and append/sanitize rules.
 * No implicit private-network trust, req.ip trust, or True-Client-IP trust.
 */
function trustedClientIp(req, options = {}) {
  const peer = normalizeIp(req?.socket?.remoteAddress || req?.connection?.remoteAddress);
  const fallback = peer || 'unknown';
  const chain = options?.trustedProxyChain;
  if (!peer || !Array.isArray(chain) || !chain.length || chain.length > 16) return fallback;
  const xff = req?.headers?.['x-forwarded-for'];
  if (typeof xff !== 'string') return fallback;
  let current = peer;
  let end = xff.length;
  for (let i = 0; i < chain.length; i++) {
    if (!matches(current, chain[i])) return fallback;
    if (end < 0) return fallback;
    // Inspect only the required suffix, with bounded work per hop. Arbitrarily
    // many/long spoofed prefix entries do not change a verified client bucket.
    const start = Math.max(0, end - 65);
    const suffix = xff.slice(start, end);
    const comma = suffix.lastIndexOf(',');
    if (comma < 0 && start > 0) return fallback;
    current = normalizeIp(suffix.slice(comma + 1));
    if (!current) return fallback;
    end = comma < 0 ? -1 : start + comma;
  }
  return current;
}

module.exports = { trustedClientIp };
