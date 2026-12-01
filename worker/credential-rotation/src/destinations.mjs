import { check, WorkerHostError } from './errors.mjs';

// Public SDK strategy contract. No environment, subscriber or subaccount fallback.
export function providerInstanceOnly(all, name) {
  const matches = all?.provider?.instance?.filter(item => item.name === name) ?? [];
  return matches.length === 1 ? matches[0] : null;
}
export async function privateOAuthDestination(name, expectedUrl) {
  try {
    const { getDestinationFromDestinationService } = await import('@sap-cloud-sdk/connectivity');
    const destination = await getDestinationFromDestinationService({ destinationName: name,
      useCache: false, selectionStrategy: providerInstanceOnly });
    check(destination?.name === name && destination.url === expectedUrl
      && destination.authentication === 'OAuth2ClientCredentials'
      && destination.proxyType === 'Internet' && !destination.isTrustingAllCertificates
      && !destination.isTestDestination && !destination.headers && !destination.queryParameters
      && !destination.proxyConfiguration && !destination.forwardAuthToken, 'PRIVATE_DESTINATION_INVALID');
    const tokens = destination.authTokens;
    check(Array.isArray(tokens) && tokens.length === 1 && !tokens[0].error
      && tokens[0].type?.toLowerCase() === 'bearer' && typeof tokens[0].value === 'string'
      && tokens[0].value.length > 0 && tokens[0].value.length <= 16384
      && !/\s/.test(tokens[0].value), 'PRIVATE_DESTINATION_INVALID');
    return Object.freeze({ token: tokens[0].value });
  } catch { throw new WorkerHostError('PRIVATE_DESTINATION_INVALID'); }
}
