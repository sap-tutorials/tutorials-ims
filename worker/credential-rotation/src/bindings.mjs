import { check, WorkerHostError } from './errors.mjs';

export function privateBindings(profile, env = process.env) {
  try {
    check(!env.DEBUG && !env.NODE_DEBUG && !env.GH_DEBUG && !env.NODE_OPTIONS
      && env.NODE_TLS_REJECT_UNAUTHORIZED !== '0' && !env.destinations
      && !env.GH_TOKEN && !env.GITHUB_TOKEN && !env.CF_HOME,
    'UNSAFE_RUNTIME');
    const app = JSON.parse(env.VCAP_APPLICATION);
    check(app.space_name === 'dev' && Array.isArray(app.application_uris) && app.application_uris.length === 0,
      'PRIVATE_DEV_PROCESS_REQUIRED');
    const vcap = JSON.parse(env.VCAP_SERVICES);
    const rows = Object.values(vcap).flat();
    check(rows.length === 3, 'BINDING_SET_INVALID');
    const select = (name, label, plan) => {
      const matches = rows.filter(row => row.label === label);
      check(matches.length === 1 && matches[0].name === name && matches[0].plan === plan
        && matches[0].credentials && typeof matches[0].credentials === 'object', 'BINDING_SET_INVALID');
      return matches[0];
    };
    return Object.freeze({
      destination: select(profile.bindings.destination, 'destination', 'lite'),
      xsuaa: select(profile.bindings.xsuaa, 'xsuaa', 'application'),
      hana: select(profile.bindings.hana, 'hana', 'hdi-shared')
    });
  } catch (error) { throw error instanceof WorkerHostError ? error : new WorkerHostError('BINDING_SET_INVALID'); }
}
