// Resource identities hash public locators only, never credential material.
import { createHash } from 'node:crypto';
import { validateManifest } from './credential-manifest.mjs';

function lockId(kind, resource, alias = null) {
  const hex = createHash('sha256').update(JSON.stringify([kind, resource, alias])).digest('hex').slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export function coordinationLockIds(manifest) {
  const m = validateManifest(manifest), result = [lockId(`provider:${m.provider.type}`, m.provider.resource)];
  for (const target of [...m.destinations, ...m.tracking]) {
    const resource = target.type.startsWith('github-') ? target.resource.toLowerCase() : target.resource;
    result.push(lockId(target.type, resource, target.alias));
  }
  return [...new Set(result)].sort();
}
export function coordinationLeaseIds(manifest) {
  const m = validateManifest(manifest);
  return [...new Set([...coordinationLockIds(m), ...m.consumers.map(target => {
    const resource = target.type === 'ci-workflow' && target.resource.includes('/.github/workflows/')
      ? target.resource.split('/').map((part, index) => index < 2 ? part.toLowerCase() : part).join('/') : target.resource;
    return lockId(`consumer:${target.type}`, resource);
  })])].sort();
}
