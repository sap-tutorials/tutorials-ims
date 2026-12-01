// Read-only source discovery hints, never an exhaustive live consumer inventory.
import { parse as parseYaml } from 'yaml';
import { githubExpressions } from './credential-rotation-github.mjs';

const ALIASES = new Set(['CONTENT_API_KEY', 'CONTENT_API_KEY_QA']);
const JOB = /^[A-Za-z0-9_-]{1,100}$/;
const WORKFLOW = /^\.github\/workflows\/[A-Za-z0-9_-]+\.ya?ml$/;
export class PublishingDiscoveryError extends Error {
  constructor() { super('Publishing workflow metadata could not be inspected; raw source withheld.'); this.code = 'PUBLISHING_DISCOVERY_FAILED'; }
}

export function discoverPublishingWorkflows(files) {
  if (!files || Object.getPrototypeOf(files) !== Object.prototype || Object.keys(files).length > 200) throw new PublishingDiscoveryError();
  const references = [], gaps = [];
  for (const [workflow, contents] of Object.entries(files)) {
    if (!WORKFLOW.test(workflow) || typeof contents !== 'string' || contents.length > 2 * 1024 * 1024) throw new PublishingDiscoveryError();
    let source;
    try { source = parseYaml(contents, { logLevel: 'silent', maxAliasCount: 25 }); }
    catch { throw new PublishingDiscoveryError(); }
    if (!source?.jobs || typeof source.jobs !== 'object' || Array.isArray(source.jobs) || Object.keys(source.jobs).length > 200) throw new PublishingDiscoveryError();
    for (const [job, body] of Object.entries(source.jobs)) {
      if (!JOB.test(job) || !body || typeof body !== 'object' || Array.isArray(body)) throw new PublishingDiscoveryError();
      const found = new Map(), problems = new Set(), active = new WeakSet();
      let count = 0;
      function scan(value, location) {
        if (++count > 10000) throw new PublishingDiscoveryError();
        if (typeof value === 'string') {
          let expressions;
          try { expressions = githubExpressions(value); } catch { throw new PublishingDiscoveryError(); }
          for (const expression of expressions) {
            const remaining = expression.replace(/\bsecrets\s*(?:\.\s*([A-Za-z_][A-Za-z0-9_]*)|\[\s*(['"])([A-Za-z_][A-Za-z0-9_]*)\2\s*\])/gi, (_match, dot, _quote, bracket) => {
              const alias = (dot ?? bracket).toUpperCase();
              if (ALIASES.has(alias)) {
                const locations = found.get(alias) ?? new Set(); locations.add(location); found.set(alias, locations);
              }
              return '';
            });
            if (/\bsecrets\b/i.test(remaining)) problems.add('indirect-secret-access');
          }
        } else if (value && typeof value === 'object') {
          if (active.has(value)) throw new PublishingDiscoveryError();
          active.add(value);
          for (const [key, child] of Object.entries(value)) {
            const next = key === 'env' ? 'environment-variable' : key === 'run' ? 'run-expression' : key === 'with' ? 'action-input' : location;
            scan(child, next);
          }
          active.delete(value);
        }
      }
      try {
        scan(source.env, 'workflow-environment');
        scan(body, 'job-expression');
      } catch { throw new PublishingDiscoveryError(); }
      // Reusable workflow forwarding can carry either named or inherited publishing
      // secrets to a consumer outside the reviewed source, even without a direct ref.
      const forwarded = Boolean(body.uses && body.secrets);
      if (forwarded && (body.secrets === 'inherit' || found.size > 0)) problems.add('reusable-workflow-forwarding');
      if (body.environment && found.size > 0) problems.add('job-environment-override');
      for (const [alias, locations] of found) references.push({ alias, workflow, job,
        locations: [...locations].sort(), jobEnvironment: Boolean(body.environment), forwarded });
      for (const code of problems) gaps.push({ workflow, job, code });
    }
  }
  const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  references.sort((a, b) => compare(a.alias, b.alias) || compare(a.workflow, b.workflow) || compare(a.job, b.job));
  gaps.sort((a, b) => compare(a.workflow, b.workflow) || compare(a.job, b.job) || compare(a.code, b.code));
  return { version: 1, metadataOnly: true, evidenceKind: 'workflow-source-hints', completeLiveMapping: false,
    references, gaps, note: 'Direct secret references are dependency hints. Runtime targets, secret precedence, active instances, actual credential identity and external/local copies still require approved live mapping and consumer verification.' };
}
