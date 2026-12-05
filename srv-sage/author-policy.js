// SAGE is an author surface. Registry migration mode must not turn it into an
// authenticated-user surface for alternative identities or unscoped tokens.
import cds from '@sap/cds';
let hasSdkIdentity, verifiedPrincipalFromUser, isSapDefaultPrincipal, observedPrincipalRoles;
try {
  ({ hasSdkIdentity, verifiedPrincipalFromUser, isSapDefaultPrincipal, observedPrincipalRoles }
    = await import('@tutorials/core/provider-principal.js'));
} catch {
  ({ hasSdkIdentity, verifiedPrincipalFromUser, isSapDefaultPrincipal, observedPrincipalRoles }
    = await import('./lib/_shared/core.bundle.mjs'));
}

export function isSapDefaultAuthor(user, { production = process.env.NODE_ENV === 'production' } = {}) {
  if (!user || user._is_anonymous || !user.is?.('Tutorial.Author')) return false;
  if (!hasSdkIdentity(user)) {
    // CAP reuses configured mock users, and owner resolution may attach a
    // synthetic authInfo to them. Only explicit local mocked authentication
    // permits that path; production always requires the SDK security context.
    return !production && cds.env.requires.auth?.kind === 'mocked'
      && !user._is_privileged && user.is('authenticated-user');
  }
  try {
    return isSapDefaultPrincipal(verifiedPrincipalFromUser(user))
      && observedPrincipalRoles(user).includes('Tutorial.Author');
  } catch {
    return false;
  }
}
