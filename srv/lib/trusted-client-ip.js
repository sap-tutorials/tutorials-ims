// Workspace-first / CF shared-bundle shim. The core helper never reads env.
let mod;
try { mod = await import('../../packages/core/trusted-client-ip.cjs'); }
catch {
  try { mod = await import('@tutorials/core/trusted-client-ip.cjs'); }
  catch { mod = await import('./_shared/core.bundle.mjs'); }
}

export function clientIpFrom(req) {
  const httpReq = req?.http?.req || req?._?.req || req;
  let trustedProxyChain;
  try { trustedProxyChain = JSON.parse(process.env.TRUSTED_PROXY_CHAIN || '[]'); }
  catch { trustedProxyChain = []; }
  return mod.trustedClientIp(httpReq, { trustedProxyChain });
}
