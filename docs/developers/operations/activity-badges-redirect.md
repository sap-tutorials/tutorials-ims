# Legacy SAP Community Activity Badges redirect MTA

The independent `tutorials-activity-badges-redirect` MTA preserves
`devrel-tools-prod-scn-badges-srv.cfapps.eu10.hana.ondemand.com` while the old
application is retired. Its only module is a standalone `@sap/approuter` with
redirect middleware and a small static bridge for old FLP fragment links.
New URLs use `https://developers.sap.com`.

This is separate from the main, MCP, and SAGE MTAs. `npm run deploy` does not
build or deploy it. It creates no service instances, consumes no tutorial-system
bindings, and makes no backend calls. The new site enforces its own login and
author authorization after the redirect.

## Deployment target

| Item | Value |
| --- | --- |
| BTP subaccount | **DevRel and Community Tools**, the old application subaccount |
| CF API | `https://api.cf.eu10.hana.ondemand.com` |
| CF org | Confirm the exact org in that subaccount; do not assume its display name |
| CF space | `prod` |
| New CF app | `activity-badges-redirect` |
| Old CF app | Verify with `cf routes`; expected `scn-badges-srv` |
| Descriptor | `mta-activity-badges-redirect.yaml` |
| Preview extension | `deploy/activity-badges-redirect-preview.mtaext` |
| Production extension | `deploy/activity-badges-redirect-prod.mtaext` |

The tutorial-system API on `api.cf.eu10-005.hana.ondemand.com` is a different
foundation. Deploy this MTA in the old landscape to receive the old route. Keep
that space and route available for as long as old URLs must work.

The base descriptor uses `no-route: true`. Both extensions explicitly enable
routes. They update the **same MTA and app**; production retains the preview
hostname for diagnostics. Verify `cf stacks` includes `cflinuxfs5` and the
Node.js buildpack supports Node 22 or 24 before deploying.

## Build and local verification

Run from a reviewed feature checkout or the merged repository root. Only this
module needs dependencies; root setup, CAP compilation, Hugo output, and HANA
access are unnecessary. The module has its own pinned dependency and lockfile.

```powershell
./scripts/quiet-run.ps1 npm.cmd ci --prefix approuter-activity-badges
./scripts/quiet-run.ps1 node --test approuter-activity-badges/test/redirects.test.cjs approuter-activity-badges/test/server.test.cjs
./scripts/quiet-run.ps1 mbt.cmd build -f mta-activity-badges-redirect.yaml -t mta_archives --mtar activity-badges-redirect.mtar
```

On bash, invoke `bash scripts/quiet-run.sh` with `npm` and `mbt`. The module custom builder
runs `npm ci --omit=dev`; no root lifecycle scripts run. Use the exact archive
filename below, not a wildcard that could select another MTA.

## Preview

Live deployment and route changes require approval for the target and scope
above. These commands document the procedure; they do not authorize a cutover.

```bash
cf login -a https://api.cf.eu10.hana.ondemand.com
cf target -o "<verified old CF org>" -s prod
cf target
cf routes
cf stacks
bash scripts/quiet-run.sh cf deploy mta_archives/activity-badges-redirect.mtar -e deploy/activity-badges-redirect-preview.mtaext -f
```

Inspect responses with **redirect following disabled**:

```bash
curl -sS -D - -o /dev/null 'https://devrel-tools-prod-scn-badges-redirect-preview.cfapps.eu10.hana.ondemand.com/showcaseBadges/13911/1/5?png=true'
curl -sS https://devrel-tools-prod-scn-badges-redirect-preview.cfapps.eu10.hana.ondemand.com/healthz
```

Expect `302`, a `Location` ending in `/community/showcaseBadges/13911/1/5?png=true`,
and health `200` with `ok`. Check profile deep links, tags, the gameboard,
`/flp/#selfie-ui`, `/flp/#tags-ui`, and representative signature images in a browser.
Check the destination separately: a correct redirect does not prove cards work.
The retirement audit observed upstream Khoros 403 failures; repair those in the
successor before calling the badge migration operationally complete.

## Approved cutover

Confirm the old app name and route bindings first. Keep it running for rollback
and freeze its deployment automation so it cannot reclaim the route.

Bind the already-running redirect app to the old route, then immediately unbind
the old app as one maintenance step. The brief overlap can load-balance requests
between both apps. This avoids leaving the route unserved during an MTA deployment.

```bash
cf map-route activity-badges-redirect cfapps.eu10.hana.ondemand.com --hostname devrel-tools-prod-scn-badges-srv
cf unmap-route <verified-old-app> cfapps.eu10.hana.ondemand.com --hostname devrel-tools-prod-scn-badges-srv
bash scripts/quiet-run.sh cf deploy mta_archives/activity-badges-redirect.mtar -e deploy/activity-badges-redirect-prod.mtaext -f
```

The production extension persists both routes in the new MTA. Verify the old
hostname redirects correctly, `/healthz` returns `200`, and `cf routes` shows
only the redirect app on the legacy hostname. Stop the old app only after these
checks pass. **Never delete the legacy route during cleanup.** Review old-MTA
route ownership before undeployment; avoid `--delete-routes` and inspect proposed
MTA changes before accepting them.

Both extensions start with temporary redirects. After verifying destination
functionality and actual legacy consumers, change `REDIRECT_STATUS` in the
production extension to `'301'` and deploy the same archive with that reviewed
extension. Permanent responses have a five-minute cache lifetime. Uploads use
307 temporarily and 308 permanently to preserve their multipart body and method.

## Rollback

Target the same old foundation, org, and space. Start and verify the old app, map
it back to the legacy route, then immediately unmap the redirect app. Restore the
preview extension so a later deploy cannot reclaim the legacy hostname.

```bash
cf start <verified-old-app>
cf map-route <verified-old-app> cfapps.eu10.hana.ondemand.com --hostname devrel-tools-prod-scn-badges-srv
cf unmap-route activity-badges-redirect cfapps.eu10.hana.ondemand.com --hostname devrel-tools-prod-scn-badges-srv
bash scripts/quiet-run.sh cf deploy mta_archives/activity-badges-redirect.mtar -e deploy/activity-badges-redirect-preview.mtaext -f
```

Recheck route ownership and representative old responses. Cached permanent
redirects cannot be revoked immediately; initial cutover uses temporary ones.

## URL compatibility

Query strings, badge-selection path segments, encoded IDs, and their ordering
remain unchanged. Unknown paths return `404`; unsupported methods return `405`.

| Legacy path | Destination path |
| --- | --- |
| `/`, `/profile[/]` | `/community-profile-ui/` |
| `/profile/<user>` | `/community-profile-ui/<user>` using history routing |
| `/showcaseBadges`, `/showcaseBadgesGroups`, `/activity` without a user | `/community-profile-ui/` |
| `/showcaseBadges/<user>[/<badge-ids>]` | Same path prefixed `/community` |
| `/showcaseBadgesGroups/<user>[/<badge-ids>]` | Same path prefixed `/community` |
| `/showcaseSingleBadge/<user>[/<badge-ids>]` | Same path prefixed `/community` |
| `/activity/<user>` | `/community/activity/<user>` |
| `/khoros/tags`, `/tags` | `/community/tags`, JSON data rather than the old tags UI |
| Supported `/khoros/*` user/board/topic/thread/event/member/RSVP endpoints | `/community/khoros/*` |
| `/devtoberfest`, `/devtoberfestContest[/<user>]` | `/devtoberfest/gameboard/` |
| `/selfie` | `/devtoberfest/selfie/` |
| `/flp/#selfie-ui`, `/flp/#tags-ui` | Browser bridge to selfie page or tags JSON |
| `POST /upload_selfie` | Method-preserving redirect to `/community/upload_selfie` |
| `/favicon.ico` | `/favicon.ico` |
| `/devtoberfest/profile/<user>` | `410` JSON explaining retirement, with current gameboard link |
| Old `/images/*`, app assets, and unsupported APIs | `404` |

The old contest-profile JSON carried historical badge-derived scores. The new
gameboard uses tutorial completions and the signed-in account; it cannot reproduce
that contract or personalize from a legacy community ID. The new image tree also
lacks many old promotional/selfie assets. This MTA preserves rendered badge-image
URLs, not the old application and its entire static asset tree.

Photos are redirected without reading or storing them. Clients must follow the
cross-origin 307/308 and satisfy destination policies; this adds no upload proxy.
Some external image fetchers reject redirects; verify actual consumers before
retiring the old runtime.

## Remaining retirement work

The successor's `/community/khoros/devtoberfestMembers` still fetches `members.json`
from the old public GitHub repo. Archiving preserves that; deletion or making it
private requires moving the dependency first. Preserve historical contest/audit
scripts if needed. Disable old deployments and remove unused GitHub secrets;
revoke or rotate the CF credential after checking whether it is shared. This MTA
introduces no deployment credentials or GitHub deployment job.
