import { privateOAuthDestination } from './destinations.mjs';

// Built-package native control client. Every call obtains a fresh private
// destination token; no human JWT, public backend credentials or local CLI auth.
export async function createPrivateControlClient(profile) {
  const { createServiceKeyWorkerControlClient } = await import('#native-control');
  return createServiceKeyWorkerControlClient({ baseUrl: profile.controlUrl,
    tokenProvider: async () => (await privateOAuthDestination(profile.destinations.control, profile.controlUrl)).token,
    fetcher: fetch });
}
