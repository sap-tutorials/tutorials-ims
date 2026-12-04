---
title: Authentication and Authorization
description: How user identity flows from browser to database — XSUAA, JWT, user resolution, scopes.
---

# Authentication and Authorization

> Source: merged from former authentication-primer.md and authentication-architecture.md, 2026-05-25.

## Primer

### Granite provider ownership and approved roles

The staged main-platform policy is described in the [Granite activation runbook](../operations/granite-security-remediation.md#main-platform-principal-registry-preparation-2026-12-04). With `PROVIDER_PRINCIPAL_MODE=capture` or `strict`, SDK-authenticated provider tuples select durable `VerifiedPrincipals` bindings and independent `Users.ID` owners. Email, native subjects and display names do not select or merge these owners. Only signed SAP-default SAP IDs can attach migrated owners; their existing ID and UUID remain stable.

CAP authorization runs after the provider policy. Admin, SuperAdmin, ContentAuthor, Tutorial.Author and KnowledgeGraph.Admin require SAP-default provenance, their distinct native scopes and current approved principal grants. Scope observations are advisory. Pre-release has a distinct grant. PAT issuance records the binding; each use rereads token, binding, owner and grant state. MCP forwarding preserves InternalWrite and independently validates a signed actor JWT against the target's bound services before matching the owner ID.

Anonymization deletes bindings, grants, PATs and legacy identity links in the same transaction as profile replacement, cancels merge requests and retains only a keyed erasure fingerprint. It rejects old tokens and automatic re-provisioning. Explicit fresh registration requires a token issued after erasure and creates new owner and binding IDs with no copied grants or history. Registered and erased owners cannot enter legacy email/history merges. The owner-ID anonymization API also supports alternative users without SAP IDs.

The default mode remains `legacy` for staged migration. This source preparation has not activated the policy or changed shared IAS/production. SAGE enforcement rejects IAS-only author sessions; supported SAP-default headless token brokering and the external extension's client configuration must be verified before fleet activation.

How user identity flows from browser to database in the tutorials platform, covering XSUAA configuration, JWT token structure, user resolution, and the differences between the Java IMS and CAP implementations.

The staged SAP-default headless broker uses the existing AppRouter session and SDK-verified provenance to exchange a narrower XSUAA token. Approved native clients use exact callback/resource/scope policies and S256; browser-bound consent and encrypted codes are atomically single-use through separately namespaced Redis markers. It stays disabled until reviewed DEV assurance and client integration. Privileged AppRouter entries pin SAP-default; end-user login remains provider-selectable. See the [enrollment and headless activation sequence](../operations/granite-security-remediation.md#sap-default-enrollment-and-headless-broker-preparation-2026-12-04).

### Token Flow

```
Browser → AppRouter → XSUAA (SAP IDP) → JWT issued
  → AppRouter forwards request + JWT to CAP srv
    → CAP extracts user identity from JWT
      → Service handler resolves DB user from identity
```

The AppRouter handles the OAuth2 login flow via XSUAA. Once authenticated, every request to the backend carries a Bearer JWT issued by XSUAA. The backend never handles login directly — it only validates and reads the token.

### XSUAA Configuration

Both systems bind to the **same XSUAA service instance** (`xsuaa-imsdev` / `xsuaa-imsqa` / `xsuaa-imsprod`). The `xs-security.json` in this repo is reference documentation only — deployment uses `org.cloudfoundry.existing-service` to bind the pre-existing instance.

#### Scopes

| Scope | Purpose | Consumers |
|-------|---------|-----------|
| `Admin` | Full admin access (CRUD, GDPR, notifications) | Internal team |
| `ContentAuthor` | Create/edit content | Tutorial authors |
| `DeveloperApp` | Tutorial progress, step completion | End users (developers.sap.com) |
| `MobileApp` | Mobile app features | SAP Events mobile app |
| `DisplayApp` | Read-only UI access (leaderboards) | Event display monitors |
| `ConsolidationScope` | Account merge operations | SCI technical user only |
| `Everyone` | Baseline access | All authenticated users |

#### Role Templates

Roles bundle scopes. Assignment happens in BTP cockpit via role collections:

- **Admin** = `Admin` + `Everyone`
- **ContentAuthor** = `ContentAuthor` + `DisplayApp` + `Everyone`
- **DeveloperApp** = `DeveloperApp` + `Everyone`
- **MobileApp** = `MobileApp` + `DisplayApp` + `Everyone`
- **DisplayApp** = `DisplayApp` + `Everyone`
- **ConsolidationScope** = `ConsolidationScope` (no `Everyone` — technical user)

### JWT Token Structure

The XSUAA JWT contains these identity-relevant claims:

```json
{
  "user_uuid": "a1b2c3d4-...",      // SAP IDP Global User ID (stable across systems)
  "email": "user@example.com",
  "given_name": "Alice",
  "family_name": "Developer",
  "user_name": "alice@example.com",  // Login name (usually email)
  "scope": ["tutorials-ims.DeveloperApp", "tutorials-ims.Everyone"],
  "xs.user.attributes": {
    "email": ["user@example.com"],
    "given_name": ["Alice"],
    "family_name": ["Developer"]
  }
}
```

The **`user_uuid`** claim is the primary identity key. It is the SAP IDP "Global User ID" — stable, unique, and consistent across all BTP services for the same person. This is what both systems use to identify users in the database.

### User Resolution: Java IMS

The Java IMS uses a multi-layer identity chain:

#### 1. AuditUserFilter (Servlet Filter)

Runs on **every** request before controllers execute:

```java
// AuditUserFilter.java
Authentication auth = SecurityContextHolder.getContext().getAuthentication();
if (auth instanceof JwtAuthenticationToken token) {
    Jwt jwt = token.getToken();
    userUuid = jwt.getClaimAsString("user_uuid");  // ← primary identity
}
```

#### 2. Technical User Mapping

Before resolving the user in the database, the filter checks `AppTechUsers` — a configured mapping of technical service account IDs to real user identifiers:

```java
Map<String, String> techUsers = appTechUsers.getTechUsersMapping();
if (techUsers.containsKey(userUuid)) {
    userUuid = techUsers.get(userUuid);  // remap technical → real account
}
```

This handles cases where a technical service (like the SCI consolidation user or the AEM proxy) calls the API on behalf of a real user. The token identifies the technical account, but the mapping redirects to the actual user.

#### 3. User Resolution + Auto-Creation

```java
// UserResolverHelperImpl.java
User user = userRepository.findOneBySapId(accountNumber);
if (user == null) {
    User newUser = new User(BasicUUIDGenerator.generate(), accountNumber);
    user = userRepository.save(newUser);
}
```

If the user doesn't exist in the database, they're created on first access with their `user_uuid` as the `sapId` field.

#### 4. SCI Enrichment (Optional)

For display purposes (leaderboards, export), the Java app calls the **SCI** (SAP Cloud Identity) service to fetch rich user profiles:

```java
sciClient.getUser(accountNumber);  // Returns displayName, email, etc.
```

This is a network call to the BTP Identity Directory via the Destination service. It provides richer profile data than what's in the JWT.

#### 5. Thread-Local Context

The resolved user's internal DB ID is stored in a thread-local for downstream access:

```java
AuditUserContext.setUserId(resolved.get().getId().toString());
```

This means any code in the request chain can access the current user without re-resolving.

### User Resolution: CAP Node.js

CAP handles most of this automatically via its XSUAA integration:

#### 1. Automatic JWT Processing

CAP's `@sap/cds` framework automatically validates the JWT and populates `req.user`:

```javascript
const user = req.user;
// user.id    → "user_uuid" claim (the SAP IDP Global User ID)
// user.attr  → { email, given_name, family_name, ... } from xs.user.attributes
// user.is('Admin') → scope check
```

No filter needed — CAP does this for every authenticated request.

#### 2. Database User Lookup + Auto-Creation

In service handlers (e.g., `completeStep`):

```javascript
let dbUser = await SELECT.one.from(Users).where({ uuid: user.id });
if (!dbUser) {
    await INSERT.into(Users).entries({
        uuid: user.id,
        legacyId: await getNextLegacyId('Users', db),
        email: user.attr?.email || '',
        firstName: user.attr?.given_name || '',
        lastName: user.attr?.family_name || ''
    });
    dbUser = await SELECT.one.from(Users).where({ uuid: user.id });
}
```

Same auto-creation behavior as Java, but:
- Profile fields (email, name) come from JWT attributes directly — no SCI call needed
- Resolution is lazy (only when the handler needs the DB user), not on every request

#### 3. Authorization

CDS annotations enforce scope requirements at the service level:

```cds
service DeveloperService @(requires: 'DeveloperApp') { ... }
service AdminService @(requires: 'Admin') { ... }
service DisplayService @(requires: 'DisplayApp') { ... }
```

CAP rejects requests without the required scope before the handler runs.

### Key Differences

| Aspect | Java IMS | CAP Node.js |
|--------|----------|-------------|
| JWT extraction | Manual (`AuditUserFilter`) | Automatic (`req.user`) |
| Identity claim | `user_uuid` from JWT | `req.user.id` (same claim) |
| Technical user mapping | `AppTechUsers` config bean | `TECH_USERS` env var + middleware |
| User auto-creation | Every request (filter) | Lazy (in handler) |
| Profile enrichment | SCI network call | JWT attributes (no call) |
| Authorization | Spring Security + annotations | CDS `@requires` |
| Request context | Thread-local (`AuditUserContext`) | `req.user` per-request |

### Technical User Authentication (Basic Auth Bypass)

Technical service accounts authenticate via HTTP Basic Auth instead of XSUAA JWTs. This handles CI/CD pipelines, the SCI consolidation service, and other machine-to-machine callers that cannot perform an OAuth2 login flow.

#### Java IMS Implementation

`AppTechUsers` is a Spring `@ConfigurationProperties` bean with two maps:

1. **`app.tech-users`** (username → password) — Credentials for Basic Auth. The `BasicAuthBypassFilter` validates incoming Basic Auth headers against this map. Valid credentials grant `SCOPE_Admin` authority without needing a JWT.

2. **`app.tech-users-mapping`** (tech_id → real_uuid) — Identity remapping. After Basic Auth succeeds, the `AuditUserFilter` checks if the authenticated identity should be remapped to a different real user for audit/context purposes.

Values are configured via Cloud Foundry environment variables (not committed to source).

#### CAP Implementation

The middleware at [srv/lib/tech-user-auth.js](../../../srv/lib/tech-user-auth.js) runs before CAP's auth middleware (registered via `cds.on('bootstrap')`). It:

1. Checks for `Authorization: Basic ...` header
2. Validates credentials against `TECH_USERS` environment variable
3. Optionally remaps identity via `TECH_USERS_MAPPING` environment variable
4. Sets `req.user` as a `cds.User` with configured roles — CAP then uses this for `@requires` checks

If no Basic Auth header is present, or credentials don't match, the middleware passes through to CAP's standard JWT authentication.

#### Configuration

**`TECH_USERS`** — Semicolon-separated entries of `username:password:role1,role2`:

```
TECH_USERS="ci-bot:s3cret:Admin;sci-consolidation:p4ss:ConsolidationScope;display-svc:token:DisplayApp"
```

- If roles are omitted, defaults to `Admin`
- Passwords must not contain colons (format limitation of the delimiter)

**`TECH_USERS_MAPPING`** — Semicolon-separated entries of `tech_username:target_uuid`:

```
TECH_USERS_MAPPING="sci-consolidation:a1b2c3d4-real-user-uuid"
```

When a mapped tech user authenticates, `req.user.id` is set to the target UUID instead of the username. The original tech username is preserved in `req.user.attr.techUser` for audit purposes.

#### Deployment

Set these as environment variables on the `tutorials-srv` Cloud Foundry app:

```bash
cf set-env tutorials-srv TECH_USERS "ci-bot:s3cret:Admin;sci-consolidation:p4ss:ConsolidationScope"
cf set-env tutorials-srv TECH_USERS_MAPPING "sci-consolidation:a1b2c3d4-real-uuid"
cf restage tutorials-srv
```

Or add to `mta.yaml` properties (referencing a credential store for secrets):

```yaml
modules:
  - name: tutorials-srv
    properties:
      TECH_USERS: ~{tech-users-credentials/value}
```

#### How It Differs From Java

| Aspect | Java (`AppTechUsers`) | CAP (`tech-user-auth.js`) |
|--------|----------------------|--------------------------|
| Config source | Spring `application.yaml` properties | Environment variables |
| Auth grant | Always `SCOPE_Admin` | Configurable roles per user |
| Identity mapping | Separate `techUsersMapping` map | Separate `TECH_USERS_MAPPING` env var |
| Middleware position | `BasicAuthBypassFilter` (before Spring Security) | `app.use()` on bootstrap (before CDS auth) |
| Fallthrough | Falls through to JWT auth if no match | Same — passes to CAP JWT if no match |

### Database Schema (Identity Fields)

```cds
entity Users : cuid {
  uuid        : UUID;         // SAP IDP Global User ID (= JWT user_uuid)
  sapId       : String(255);  // Legacy: same as uuid for most users
  legacyId    : Integer64;    // HANA sequence ID for Java IMS compatibility
  email       : String(255);
  firstName   : String(255);
  lastName    : String(255);
  displayName : String(255);
}
```

- `uuid` is the primary identity key, matching `req.user.id` / JWT `user_uuid`
- `sapId` exists for backward compatibility with Java IMS (which used this as the lookup field)
- `legacyId` is the HANA sequence integer ID used by Java IMS consumers

### Public Access + Lazy Login (AppRouter)

Tutorial pages are publicly readable without authentication. Login is triggered on demand when a user wants interactive features (progress tracking, step completion).

#### Route Architecture

```
xs-app.json routes (evaluated top-to-bottom):

/login          → authenticationType: "xsuaa"  (triggers OAuth flow)
/auth/user      → authenticationType: "xsuaa"  (returns user info if logged in)
/admin/*        → authenticationType: "xsuaa"  (admin API)
/display/*      → authenticationType: "xsuaa"  (display API)
/api/v1/*       → authenticationType: "xsuaa"  (consolidation API)
/api/*          → authenticationType: "xsuaa"  (developer API)
/*              → authenticationType: "none"   (static content — PUBLIC)
```

#### Login Flow

```
1. User visits /tutorials/some-tutorial
   → AppRouter serves static HTML (no auth, authenticationType: "none")
   → Frontend shows empty profile icon (no session)

2. User clicks profile icon
   → Frontend navigates to /login (with return URL in browser state)
   → AppRouter route has authenticationType: "xsuaa"
   → AppRouter redirects to SAP IDP authorize endpoint
   → User authenticates (or SSO resolves automatically)
   → SAP IDP redirects back to AppRouter callback
   → AppRouter sets session cookie, redirects to /

3. User is back on the page with valid session
   → Frontend calls GET /auth/user → returns user info
   → Profile icon shows user name/avatar
   → API calls to /api/* now include the session cookie
   → Progress tracking, step completion enabled
```

#### Frontend Auth Detection

The frontend checks authentication state by calling `GET /auth/user`:

```javascript
// On page load
const res = await fetch('/auth/user');
if (res.ok) {
  const user = await res.json();
  // user = { authenticated: true, id, email, givenName, familyName }
  // → show profile, enable interactive features
} else {
  // 401 → not logged in
  // → show empty profile icon, disable write features
}
```

The `/auth/user` route in `xs-app.json` has `authenticationType: "xsuaa"`, so the AppRouter will only forward the request to the CAP backend if the user has a valid session. If not, the AppRouter returns 401 directly (never reaches CAP).

#### Key Design Points

- **Static content is fully public** — no redirect to login, no flash of login page
- **API routes require auth** — the AppRouter enforces XSUAA session before proxying to CAP
- **Login is explicit for first-time visitors** — a browser that has never authenticated here is only sent to `/login` by a deliberate user action (clicking the profile icon)
- **Returning visitors are silently re-logged-in** — once a browser completes a successful login, a durable `auth.returning` localStorage flag is set. On later sessions, `maybeAutoLogin()` (in `hugo/layouts/partials/header.html`) auto-redirects such a browser to `/login` once per session on any non-homepage page. Because the user already has an IDP SSO session, the OAuth flow resolves transparently — no login screen. The homepage `/` is always exempt, and logout sets `autologin.optout` to suppress this until the next deliberate login. This is the #1689 balance: no-account visitors never see a login screen, account holders never have to click "login" each day.
- **SSO is transparent** — if the user is already authenticated with SAP IDP (e.g., from another SAP site), the OAuth flow resolves immediately without showing a login form
- **Session cookie** — after login, the AppRouter session cookie persists until the user logs out or the session expires. Subsequent page navigations retain the authenticated state.

### Unauthenticated Endpoints

Two endpoints bypass XSUAA entirely:

| Endpoint                             | Why Unauthenticated                                                     |
|--------------------------------------|-------------------------------------------------------------------------|
| `GET /build/catalog`                 | Called by CI/CD pipeline at build time (no user context)                |
| `WS /socket.io/`, `/ws/event-stream` | Socket.IO transport + anonymous event stream (kiosk monitors, no login) |

These are registered via `cds.on('bootstrap')` (before CDS auth middleware) so they don't require authentication.

### Local Development

For local development with `cds watch`, CAP uses mock authentication:

```bash
cds watch  # → mock auth enabled, any user accepted
```

To test with real XSUAA tokens locally, use `cds bind`:

```bash
cds bind -2 xsuaa-imsdev  # Bind to real XSUAA instance
cds watch --profile hybrid # Use bound services
```

This issues real JWTs through the SAP IDP login flow, matching production behavior.

## Architecture Reference

### Identity Provider

The platform uses the **default SAP ID Service** (`accounts.sap.com`) as its Identity Provider. This is the shared SAP-managed IDP that supports SAP Universal ID — any user who has registered at account.sap.com can authenticate.

#### Why Default IDP (Not Custom IAS)

| Concern | Default SAP ID Service | Custom IAS Tenant |
|---------|----------------------|-------------------|
| Universal ID login | Supported natively | Also supported |
| User provisioning | None needed — open registration | None needed (can federate) |
| Technical users for automation | Not possible (humans only) | Yes — admin-managed |
| Custom branding | No | Yes |
| MFA policies | SAP-managed | Fully configurable |
| Cost/complexity | Zero | Requires tenant setup |

**Decision:** Default IDP is sufficient because:
- The app is public-facing — anyone with a Universal ID should be able to use it
- No need for custom login pages or MFA policies
- Automation uses service keys with `client_credentials` (no IDP involved)
- Technical user needs are minimal and handled via XSUAA directly

#### When to Reconsider

Switch to a custom IAS tenant if you later need:
- Corporate SSO federation (customer IDPs via SAML/OIDC)
- Named technical users with audit identity (beyond service keys)
- Certificate-based automation auth with rotation policies
- Social login (Google, GitHub, etc.)
- Fine-grained conditional access rules

---

### Social Sign-In Page and IdP Pinning

The platform provides a themed public sign-in page (`/signin`) that presents a **per-provider picker** — one button per identity provider — and pins the chosen IdP so the user never sees XSUAA's raw IdP-chooser screen. The admin-console setup for each provider is documented in [ias-setup.md § Step 8](../operations/ias-setup.md#step-8-social--corporate-identity-providers-the-live-production-setup).

#### Sign-In Page (`/signin`)

The `/signin` page is a public, unauthenticated Hugo page (`hugo/layouts/signin.html`, served by AppRouter with `authenticationType: "none"`). It presents **five** provider buttons (RPT-style: logo + label, full-width stacked):

| Button | Routes to | Backing IdP |
|--------|-----------|-------------|
| **Continue with GitHub** | `/login?sap_idp=sap.custom,GitHub` | IAS Corporate IdP `GitHub`, backed by the in-approuter [GitHub-OIDC shim](#github-oidc-shim) |
| **Continue with Google** | `/login?sap_idp=sap.custom,Google` | IAS Corporate IdP `Google` (OIDC-native) |
| **Continue with Hugging Face** | `/login?sap_idp=sap.custom,Hugging%20Face` | IAS Corporate IdP `Hugging Face` (OIDC-native) |
| **Continue with LinkedIn** | `/login?sap_idp=sap.custom,LinkedIn` | IAS Corporate IdP `LinkedIn` (OIDC-native) |
| **Continue with SAP ID** | `/login?sap_idp=sap.default` | SAP ID Service (direct XSUAA trust) |

> **No Microsoft, no Apple.** Microsoft is not configured. Apple is intentionally omitted — "Sign in with Apple" requires a paid Apple Developer account. The live button set is exactly the five above; the authoritative source is `hugo/layouts/signin.html`.

The `/signin` page is reached when an anonymous visitor deliberately signs in (the shellbar profile action redirects to `/signin?returnTo=<path>`); a same-origin-guarded inline script forwards that `returnTo` onto the chosen `/login?sap_idp=…` URL so the user lands back where they started. The silent returning-visitor auto-login (`maybeAutoLogin`, issue #1689) still targets `/login` directly — it resolves transparently against an existing IdP SSO session and must not surface the page.

Every flow reaches the same app via XSUAA, which re-issues its own OAuth token. The user sees XSUAA's token in the session, not the upstream IdP's token.

#### IdP Pinning via `sap_idp` Query Parameter

The `/login` route in `xs-app.json` is configured with `dynamicIdentityProvider: true`. This enables the `sap_idp` query parameter, which comes in two forms:

```
/login?sap_idp=sap.default            → login_hint={"origin":"sap.default"}  (direct XSUAA trust)
/login?sap_idp=sap.custom,<IAS Name>  → login_hint={"origin":"sap.custom"} + IAS idp=<Name>
```

- **Direct form** (`sap.default`) pins an XSUAA trust origin directly — SAP ID Service.
- **Chain form** (`sap.custom,<Name>`) is required for every corporate OIDC IdP nested inside IAS. XSUAA routes to the `sap.custom` IAS trust origin, then IAS applies `idp=<Name>` to select the specific provider. **A bare `sap_idp=GitHub` does NOT work** — XSUAA has no such origin, so it falls through to the default IdP. The `<Name>` must exactly match the Corporate IdP **Display Name** configured in IAS (`GitHub`, `Google`, `Hugging Face`, `LinkedIn`).

The AppRouter translates `sap_idp` into an XSUAA `login_hint` claim; XSUAA bypasses the chooser and jumps straight to the specified IdP. The user never sees an "Account Chooser" dialog.

> **Caveat — IdP switch needs an existing-session bust.** An existing IAS SSO session can be reused instead of honoring the freshly-chosen IdP (IAS `prompt=login` would force a re-auth, but the approuter does not forward `prompt`). Switching providers reliably requires `/logout` first — see [Session and IdP Switching](#session-and-idp-switching). Tracked as a follow-up.

#### GitHub-OIDC Shim

GitHub is **OAuth 2.0 only** — no OIDC discovery document, no `id_token`, no JWKS — so IAS cannot federate it as an OpenID Connect Corporate IdP directly. A small OIDC-compliant shim runs **inside the approuter** (`approuter/lib/github-oidc-shim.js`, signing keys in `approuter/lib/github-oidc-keys.js`), wrapping GitHub's OAuth2 so IAS sees a standard OIDC provider.

- **Mount:** `/github-oidc/*` on the approuter — `/.well-known/openid-configuration`, `/authorize`, `/callback`, `/token`, `/jwks`, `/userinfo`.
- **IAS registration:** a Corporate IdP of type **OpenID Connect Compliant** pointed at `https://<approuter-host>/github-oidc/.well-known/openid-configuration`.
- **Flag:** gated by `GITHUB_OIDC_ENABLED` (approuter env, read at call time). Currently `"true"` on DEV and PROD. Off ⇒ the GitHub button falls through to the default IdP.
- **Tokens:** the authorize→token correlation is an encrypted A256GCM JWT; an issued-code hash in Redis is consumed atomically before minting the RS256 `id_token`. Codes are single-use across AppRouter replicas; missing/failed Redis rejects issuance/redemption. PKCE S256 is required.
- **Client binding:** both client ID and secret are required. `GITHUB_OIDC_IAS_REDIRECT_URI` pins the exact IAS callback for authorize, error redirects, callback context, and token redemption. AppRouter binds `tutorials-redis-websocket` (override name with `GITHUB_OIDC_REDIS_INSTANCE`). See the [Granite rollout checks](../operations/granite-security-remediation.md).
- **Secrets:** all in BTP Credential Store, never in `.mtaext` or source — see [ias-setup.md § Step 8c](../operations/ias-setup.md#step-8c--github-needs-the-github-oidc-shim) for the five aliases and the full GitHub + IAS admin steps.
- **Bridge identity key:** GitHub's **numeric user id** is the bridge's OIDC `sub`; the GitHub handle is carried separately as `githubLogin`. Email is advisory at this boundary. Verify downstream IAS/XSUAA subject and role-principal mapping separately; the DEV canary observed reuse of a BTP origin/email shadow principal across local IAS and GitHub (see the [canary identity gate](../operations/granite-security-remediation.md#remaining-identity-and-migration-gates) and [known boundary](#known-boundary-social-login-without-sap-id-account)).

These are the hardened source contracts. Verify deployed artifacts and the actual IAS provider before treating them as live guarantees. The 2026-12-02–03 DEV inspection found that the shared `GitHub` provider still targets the PROD bridge with PKCE disabled. Normal DEV GitHub login therefore does not exercise the hardened DEV bridge. Provider creation also requires reviewing application trust: all nine inspected trusting applications had **Trust All Identity Providers** enabled. See the [Granite DEV verification](../operations/granite-security-remediation.md#dev-verification-2026-12-02-to-2026-12-03) for scope and remaining gates.

The 2026-12-03 redirect traces also confirm that DEV and PROD use the same subaccount/XSUAA zone and the same **SAP Developers** IAS login client. Their separate IAS service bindings do not isolate this browser flow. The [isolation preparation](../operations/granite-security-remediation.md#dev-identity-isolation-preparation-2026-12-03) records the application mapping, a proposed dedicated DEV subaccount/test tenant, and the static/live verification gates.

The [separate DEV canary](../operations/granite-security-remediation.md#dev-canary-verification-2026-12-03) is deployed in Tutorial System DEV, trusted to the existing DEV-dedicated `al7quhru7` realm (supplier type **Productive**). Startup/deployment guards and live metadata confirm its separate subaccount/XSUAA zone and actual IAS login client. Registered SAP and GitHub flows passed missing-role/authorized-access checks; binding/SDK checks rejected cross-environment tokens. GitHub trusts only the new business application. S256, nonce and RFC 9207 issuer validation are now enabled and verified on that dedicated provider. Native BTP origin/email principal reuse remains an explicit migration gate. The existing shared DEV platform is not migrated by this canary.

The [DEV rollout results](../operations/granite-security-remediation.md#dev-issuer-rollout-and-principal-mapping-results-2026-12-03) record deployment of PR #3250, RFC 9207 success/error issuer responses and a canonical GitHub UUID derived from its numeric identity. UUID emission defaults off and is enabled only in the DEV extension. Fresh SDK-validated local/GitHub tokens have different UUIDs but still share the XSUAA subject, user ID and email-based user name. Neither the application's Global User ID/None mapping nor a dedicated-provider enriched `NameID` using `user_uuid` separated these principals in the tested flows; both experiments were rolled back. SAP documents that application subject settings are ignored with corporate user-store federation disabled. Independent UUID-principal grants remain unverified; a UUID claim alone does not establish isolation.

The canary chooser seen during browser testing came from using `idp` on an AppRouter URL. AppRouter requires `sap_idp`; direct XSUAA authorization requests use `idp`. The canary's existing provider buttons already use the correct selectors, and fresh corrected GitHub login bypassed the chooser. No product source or shared/production trust change was needed.

The [IAS-to-XSUAA diagnosis](../operations/granite-security-remediation.md#ias-to-xsuaa-principal-diagnosis-2026-12-03) narrows the native-principal issue: IAS token logs confirm that the `NameID` experiment sent GitHub's UUID as `sub`. A later enrichment also sent a UUID-valued `user_name`. Fresh XSUAA tokens still reused the email-based principal. Both enrichments are removed and the original canary grant is restored. Native principal reuse remains recorded; application authorization can progress using the distinct validated UUIDs.

**Approved provider policy:** BTP administration, authors and application administrators use **SAP-default (`sap.default`) and their SAP IDs**. Alternative sign-ins are for end users only. SAP-default authentication is necessary for privileged human access and still needs an explicit role grant. The [canary policy](../operations/granite-security-remediation.md#sap-default-privileged-access-and-uuid-grants-2026-12-03) adds independent issuer/tenant/origin/provider-ID grants at router and backend. [Live token verification](../operations/granite-security-remediation.md#sap-default-token-compatibility-2026-12-04) found that SAP-default supplies a SAP ID in its signed `user_uuid` claim. The compatibility fix accepts that format only from validated SAP-default; alternatives retain UUID identities. [DEV canary 1.1.1 assurance](../operations/granite-security-remediation.md#dev-canary-deployment-and-grant-assurance-2026-12-04) verified independent grants, SAP-default-only privileged access, revocation and expiry at router and backend. Main/MCP/SAGE integration and privileged-grant migration follow this assurance.

#### Identity Resolution Across IdPs

All IdPs federate through a single XSUAA instance. When a user authenticates via any flow:

1. **Authentication** happens at the upstream IdP (SAP ID Service directly, or a corporate/social provider via IAS)
2. **Token re-issuance** happens at XSUAA — a new JWT is issued to the app with:
   - `user_uuid` claim = stable unique identifier (from SAP ID or IAS)
   - `email` claim = user's email address (if provided by the IdP; advisory for social providers)
   - `given_name`, `family_name` = user profile fields
3. **Identity merge** (via the `(iss,sub)` resolver in `packages/core/resolve-db-user.js`, #2552): if the same human logs in via different providers with the same email, the resolver's email tier merges both logins to the same `user_uuid`. This lets a user switch between SAP ID and a social provider without creating duplicate accounts — subject to the [known boundary](#known-boundary-social-login-without-sap-id-account) below.

#### Session and IdP Switching

**Caveat: Switching IdPs requires logout first.** This is an AppRouter/XSUAA constraint:

- If a user logs in via `sap.default` (SAP ID Service) and gets a session cookie
- And then tries to log in via `sap.custom` (IAS) **without logging out first**
- The AppRouter sees the existing session and skips the authentication flow — the user remains logged in as the previous identity

**Workaround:** The app's logout flow clears the session cookie. After logout, a user can click either sign-in button and be routed to the corresponding IdP.

#### Known Boundary: Social Login Without SAP ID Account

When a user logs in via a social provider (GitHub, Google, Hugging Face, LinkedIn via IAS) **and no matching email exists on a prior SAP ID login**:

- A new `Users` database row is created with `sapId = null`, keyed by the provider's `(issuer, subject)`. For GitHub specifically the subject is the **numeric GitHub user id** (never the email, which is advisory and often null); the GitHub handle is stored as `githubLogin`.
- Later, if the same human logs in via SAP ID Service with the same email but a different identity key, the resolver detects the email collision but **cannot auto-merge** because the two logins carry different `(iss, sub)` keys (issue #2552).
- **Why email can't rescue this:** `Users.email` is NULL on the large majority of PROD rows and backfills lazily on login, so a social user whose SAP-ID row has no email yet will miss the email-match tier and get a separate `user_uuid`.
- **Workaround:** an explicit account merge via `/admin-ui/#account-merge` (requires `Admin` scope), or a future user-facing merge endpoint.

This edge case only affects users who sign in socially *before* ever having a resolvable SAP ID email on file. Most SAP developers have an existing SAP ID with a known email, so the happy path (same email → automatic merge) covers the common case.

---

### XSUAA Configuration

The XSUAA instance (`tutorials-xsuaa`) is configured via `xs-security.json`.

#### Scopes

| Scope | Purpose | Who gets it |
|-------|---------|-------------|
| `Admin` | Full admin access (CRUD on all entities) | Manual role collection assignment |
| `SuperAdmin` | Publish/unpublish operations | Manual role collection assignment |
| `ContentAuthor` | Create and edit content | Manual role collection assignment |
| `DeveloperApp` | Legacy scope (unused for public access) | Not required for normal users |
| `MobileApp` | Mobile app features | Manual role collection assignment |
| `DisplayApp` | Read-only UI access (event monitors) | Manual role collection assignment |
| `ConsolidationScope` | Account merge operations | Service-to-service (SCI) |
| `Everyone` | Baseline access marker | Manual role collection assignment |

#### Role Collections

| Role Collection | Includes | Assigned to |
|----------------|----------|-------------|
| Tutorials SuperAdmin | SuperAdmin + Admin + Display + Developer + Everyone | Platform operators |
| Tutorials Admin | Admin + Display + Developer + Everyone | Content administrators |
| Tutorials Developer | DeveloperApp + Everyone | Not needed for public access |
| Tutorials Display | Display + Everyone | Event monitor operators |

#### Important: Role Collections Are NOT Auto-Assigned

Users who log in via SAP ID Service do **not** automatically receive any role collection. Role collections must be manually assigned in BTP Cockpit (Security → Role Collections → assign user) or auto-assigned via Trust Configuration settings.

This is why public-facing services use `@requires: 'authenticated-user'` instead of scope-based authorization — see [Service Authorization](#service-authorization) below.

---

### Service Authorization

#### CAP `@requires` Annotations

| Service | Path | `@requires` | Access Level |
|---------|------|-------------|--------------|
| **DeveloperService** | `/api` | `'authenticated-user'` | Any logged-in user |
| **ScannerService** | `/scanner` | `'authenticated-user'` | Any logged-in user |
| **AdminService** | `/admin` | `'Admin'` | Scope-protected |
| **DisplayService** | `/display` | `'DisplayApp'` | Scope-protected |
| **ConsolidationService** | `/api/v1` | `'ConsolidationScope'` | Service-to-service |
| **SearchService** | `/search` | `'any'` | Fully public (no auth) |
| **EventStreamService** | `/event-stream` | `'any'` | Fully public (no auth) |

#### Understanding `@requires` Values

- **`'any'`** — No authentication required. Anyone can call the endpoint, even without a JWT. Use for truly public data (search, event streams, build catalog).
- **`'authenticated-user'`** — A valid JWT must be present, but no specific scope is needed. The user just needs to have logged in successfully. This is the standard pattern for public apps where any registered user should have access.
- **`'ScopeName'`** — The JWT must contain this specific scope, which requires the user to have a role collection assigned that includes a role template referencing that scope. Use for admin/operational endpoints.

#### Why DeveloperService Uses `authenticated-user`

The DeveloperService is the main public-facing API for tutorial progress tracking. It uses `'authenticated-user'` rather than the `'DeveloperApp'` scope because:

1. **Scalability** — millions of community users should be able to track progress without admin intervention
2. **No provisioning** — users don't need a role collection assigned in BTP Cockpit
3. **Identity is sufficient** — the JWT's `sub` claim provides the user identity needed for progress tracking; no elevated privilege is required to complete tutorial steps
4. **Graceful first-use** — the service handles unknown users by returning empty progress, allowing the frontend to show "log in to start tracking"

---

### Authentication Flows

#### Public Tutorial Browsing (Unauthenticated)

```
User → AppRouter → /content/tutorials/:slug → CAP content-store → HANA BLOB → HTML
User → /search → SearchService → results (no auth)
User → /build/catalog → catalog JSON (no auth)
```

No login required. Tutorial content, search, and catalog data are fully public.

#### Progress Tracking (Authenticated)

```
User clicks "Complete Step"
  → AppRouter detects no session
    → Redirect to SAP ID Service login
      → User authenticates with Universal ID
        → XSUAA issues JWT (sub = user's unique ID)
          → AppRouter sets session cookie
            → Request forwarded to CAP with JWT
              → DeveloperService checks 'authenticated-user' ✓
                → req.user.id = JWT sub claim
                  → Progress stored against Users.uuid
```

#### Admin Operations (Scope-Protected)

```
Admin navigates to /admin-ui/
  → AppRouter requires auth → login redirect
    → After login, JWT includes scopes IF role collection assigned
      → AdminService checks 'Admin' scope in JWT
        → Access granted or 403 Forbidden
```

Admins must have the "Tutorials Admin" or "Tutorials SuperAdmin" role collection manually assigned in BTP Cockpit.

---

### Automation & Service-to-Service Auth

#### Client Credentials (No IDP Involved)

For CI/CD pipelines and automation scripts that need to call protected CAP endpoints:

```bash
# Create a service key for the XSUAA instance
cf create-service-key tutorials-xsuaa automation-key

# Fetch token using client credentials grant
curl -X POST "$XSUAA_URL/oauth/token" \
  -d "grant_type=client_credentials" \
  -d "client_id=$CLIENT_ID" \
  -d "client_secret=$CLIENT_SECRET"
```

The token's scopes come from the `authorities` array in `xs-security.json` (if configured) or can be limited per service key.

#### Content Publishing

Content publishing uses a simpler bearer token mechanism:

```bash
# Set in CI secrets and on the deployed app
export CONTENT_API_KEY="<DEV-content-api-key — fetch from BTP credstore, do NOT commit>"

# The publish script includes this as Authorization: Bearer header
npm run publish-content
```

This is validated in `srv/lib/content-store.js` — not through XSUAA. It's a deliberate simplification for the build pipeline.

#### Adding `authorities` for Automation (If Needed)

To grant scopes to service keys via `client_credentials`, add to `xs-security.json`:

```json
"authorities": [
  "$XSAPPNAME.SuperAdmin",
  "$XSAPPNAME.ContentAuthor"
]
```

This is NOT currently configured. Add it only if automation scripts need XSUAA-scoped access beyond the `CONTENT_API_KEY` pattern.

---

### User Identity in CAP

#### How Users Are Identified

```js
// In any CAP service handler:
const user = req.user;         // CAP User object
const userId = req.user.id;    // JWT 'sub' claim (Universal ID unique identifier)
```

The `sub` claim from the JWT maps to `Users.uuid` in the database. This is stable across sessions and devices for the same Universal ID account.

#### First-Time User Handling

The DeveloperService handles unknown users gracefully:

```js
const dbUser = await SELECT.one.from(dbUsers).where({ uuid: user.id });
if (!dbUser) return { completedSteps: [], points: 0, badges: [] };
```

A User record is created lazily on first meaningful interaction (e.g., completing a step), not on first login.

---

### Security Boundaries Summary

```
┌──────────────────────────────────────────────────────┐
│ PUBLIC (no auth)                                      │
│  /content/tutorials/*   Tutorial HTML from HANA      │
│  /search/*              Full-text search             │
│  /event-stream/*        WebSocket events             │
│  /build/catalog         Build pipeline data          │
│  /build/navigator       Navigation metadata          │
├──────────────────────────────────────────────────────┤
│ AUTHENTICATED (valid JWT, any user)                   │
│  /api/*                 Progress tracking, steps     │
│  /scanner/*             QR code scanner              │
├──────────────────────────────────────────────────────┤
│ SCOPE-PROTECTED (specific role collection required)   │
│  /admin/*               Admin CRUD (Admin scope)     │
│  /display/*             Event monitors (DisplayApp)  │
│  /api/v1/*              Account merge (Consolidation)│
├──────────────────────────────────────────────────────┤
│ CUSTOM TOKEN                                         │
│  POST /content/publish  CONTENT_API_KEY bearer       │
│  POST /content/rollback CONTENT_API_KEY bearer       │
└──────────────────────────────────────────────────────┘
```

---

### Data Privacy Integration (DPI) readiness

Issue [#960](https://github.com/sap-tutorials/tutorials-ims/issues/960) landed the `@PersonalData` annotation cleanups that make the schema ready for the SAP Data Privacy Integration (DPI) service, but the plugin adoption (`@cap-js/data-privacy`) is **deferred** to plugin 1.x GA due to an upstream bug in 0.6.2 (see the spec at `docs/superpowers/specs/2026-07-04-960-data-privacy-plugin-design.md`, "Scope revision" section).

**What is in place today**:

- 13 entities annotated with `@PersonalData.EntitySemantics` covering the full DataSubject / DataSubjectDetails / Other spectrum
- `cascade: 'delete'` on 7 user-owned detail entities (PrizeRecords, AccomplishmentRecords, DeveloperEnvironmentTabs, DeveloperEnvironmentLinks, CodeCheckSubmissions, ValidateAnswerSubmissions, AuthorAiRequests); driven by `srv/lib/anonymization-cascade.js`. Hybrid test coverage: `test/hybrid/anonymization-cascade-compositions.test.js`.
- `cascade: 'identity-replace'` on Users, `cascade: 'audit-only'` on TaskRecords, `cascade: 'null-personal'` on Advocates
- `DataSubjectRole: 'Developer'` on the three admin-authored audit entities (AnalyticsQueryHistory, AnalyticsSavedQuery, BranchDecisions) that stay `EntitySemantics: 'Other'`
- Concepts moved from `@PersonalData: {Other}` (which existed only to register with audit-logging) to `@cds.changelog` — the semantically correct home for admin merge/veto/rename curation trail

**What is NOT in place today** (planned for a follow-up issue):

- `/dpp/information` and `/dpp/retention` endpoints — require `@cap-js/data-privacy` install, which is blocked on plugin 1.x GA
- xs-security scopes `$XSAPPNAME.PersonalDataManagerUser` and `$XSAPPNAME.DataRetentionManagerUser` — pending plugin install
- Approuter routes for `/dpp/*` — pending plugin install
- Retention *windows* — those live in DPI's own admin UI (organizational attribute + condition set → rule). CDS annotations declare which entities carry personal data; DPI decides how long

**When plugin 1.x ships**, the follow-up issue can pick up cleanly: the annotations are already correct, and the ready blueprints for xs-security wiring, approuter routes, and smoke tests live in the original plan at `docs/superpowers/plans/2026-07-04-960-data-privacy-plugin.md` (Tasks 7, 8, 9).

---

### Future Considerations

#### If You Need Finer-Grained Control on DeveloperService

Add `@restrict` annotations at the entity/action level without changing the service-level `@requires`:

```cds
@requires: 'authenticated-user'
service DeveloperService {
  @restrict: [{ grant: 'READ', to: 'authenticated-user' }]
  entity Tutorials as projection on ...;

  @restrict: [{ grant: 'WRITE', to: 'authenticated-user', where: 'user_uuid = $user' }]
  entity TaskRecords as projection on ...;
}
```

#### If You Migrate to IAS

1. Create IAS tenant and establish trust with BTP subaccount
2. Configure user federation (SAP ID Service can be an upstream IDP to IAS)
3. Update `oauth2-configuration.redirect-uris` in `xs-security.json`
4. No changes needed to CAP service code — `authenticated-user` works with any trusted IDP
